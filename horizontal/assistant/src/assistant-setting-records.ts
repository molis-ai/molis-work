import { ASSISTANT_BUDGET_SETTING, DEFAULT_ASSISTANT_BUDGETS, isAssistantBudget, assistantBudgetSchema } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE, isAssistantProactive, assistantProactiveSchema } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { ASSISTANT_IDENTITY_SETTING, ASSISTANT_PICTURE_SETTING, type AssistantIdentity, assistantIdentitySchema, assistantPictureSchema, DEFAULT_ASSISTANT_IDENTITY } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { rollbackPreservingError, type openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { resolveEffectiveSetting, type SettingSnapshot, type SettingsOwnerScope, type SettingsRequestIdentity, type SettingsTransaction, type SettingsWriteReceipt, bindSettingsHandlers, defineSettingsActions, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { assistantErrors } from "./assistant-errors.js";
import { checkedIdentity, checkedPicture } from "./assistant-identity.js";
import type { ActionCallContext, ActionHandlerBinding, ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { SettingsDeclaration } from "@molis-ai/molis-work-contracts/platform/settings";
import type { AssistantStore } from "./assistant-store.js";

function checkedBudgets(value: unknown) {
  if (!isAssistantBudget(value)) throw assistantErrors.setting_invalid("Invalid assistant budget", { key: "workbench.settings-assistant.budgets-invalid" });
  return value;
}

export const LOOKBACK_KEY = "assistant.lookback";

function checkedProactive(value: unknown) {
  if (!isAssistantProactive(value)) throw assistantErrors.setting_invalid("Invalid proactive help preference", { key: "workbench.settings-assistant.proactive-invalid" });
  return value;
}

/** Each preference: the row it is kept in, what holds until the person says otherwise, and what a value has to be. */
const PREFERENCES: ReadonlyMap<string, { readonly name: string; readonly fallback: () => JsonValue; readonly check: (value: JsonValue) => unknown }> = new Map([
  [ASSISTANT_BUDGET_SETTING, { name: "budgets", fallback: (): JsonValue => DEFAULT_ASSISTANT_BUDGETS, check: checkedBudgets }],
  [LOOKBACK_KEY, { name: "lookback", fallback: (): JsonValue => LOOKBACK_DEFAULT, check: (value: JsonValue) => lookbackHours(value) }],
  [ASSISTANT_PROACTIVE_SETTING, { name: "proactive", fallback: (): JsonValue => ({ ...DEFAULT_ASSISTANT_PROACTIVE }), check: checkedProactive }],
  [ASSISTANT_IDENTITY_SETTING, { name: "identity", fallback: (): JsonValue => ({ ...DEFAULT_ASSISTANT_IDENTITY }) as unknown as JsonValue, check: checkedIdentity }],
  [ASSISTANT_PICTURE_SETTING, { name: "picture", fallback: (): JsonValue => null, check: checkedPicture }],
]);
function preference(key: string) {
  const found = PREFERENCES.get(key);
  if (!found) throw assistantErrors.setting_invalid("Unknown assistant setting", { key: "common.error.invalid" });
  return found;
}

export const assistantReceiptPrefix = (projectId: string | null) => "preferences/receipt/" + JSON.stringify(projectId) + "/";

/** The active preferences, their revisions and accepted requests share the Assistant's original SQLite table. */
export class AssistantSettingRecords {
  constructor(private readonly db: ReturnType<typeof openHomeSqliteDatabase>) {}
  readonly #changes = new Map<string, Set<(actor: string) => void>>();

  /** Told once a preference has been written, by the name of its row (`PREFERENCES`). */
  onChanged(name: "budgets" | "proactive" | "identity", notify: (actor: string) => void) {
    const told = this.#changes.get(name) ?? new Set();
    this.#changes.set(name, told.add(notify));
    return () => told.delete(notify);
  }

  private row(actorId: string, key: string) {
    return this.db.prepare("SELECT value, revision FROM assistant_settings WHERE actor_id=? AND key=?").get(actorId, key);
  }

  get(actorId: string, key: string): string | null {
    const row = this.row(actorId, key);
    return row ? String(row.value) : null;
  }

  set(actorId: string, key: string, value: string) {
    this.db.prepare(`INSERT INTO assistant_settings(actor_id,key,revision,value) VALUES (?, ?, 1, ?)
      ON CONFLICT(actor_id,key) DO UPDATE SET revision=assistant_settings.revision+1, value=excluded.value`).run(actorId, key, value);
    // Readers run after the surrounding synchronous transaction and always read the committed value.
    const told = this.#changes.get(key);
    if (told) queueMicrotask(() => { for (const notify of told) notify(actorId); });
  }

  remove(actorId: string, key: string) { this.db.prepare("DELETE FROM assistant_settings WHERE actor_id=? AND key=?").run(actorId, key); }

  private atomic<T>(write: boolean, run: () => T): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try { const result = run(); this.db.exec("COMMIT"); return result; }
    catch (error) { rollbackPreservingError(error, () => this.db.exec("ROLLBACK")); throw error; }
  }

  read(actor: string, keys: readonly string[]) {
    return this.atomic(false, () => keys.map(key => this.snapshot(actor, key)));
  }

  private effectiveValue(actor: string, key: string): JsonValue {
    const effective = resolveEffectiveSetting(this.read(actor, [key])[0]!);
    if (effective.state !== "ok") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
    return effective.value;
  }

  budgets(actor: string) {
    return checkedBudgets(this.effectiveValue(actor, ASSISTANT_BUDGET_SETTING));
  }

  lookbackStart(actor: string, now: Date) {
    return new Date(now.getTime() - lookbackHours(this.effectiveValue(actor, LOOKBACK_KEY)) * 3_600_000);
  }

  proactive(actor: string) {
    return checkedProactive(this.effectiveValue(actor, ASSISTANT_PROACTIVE_SETTING));
  }

  identity(actor: string) {
    return checkedIdentity(this.effectiveValue(actor, ASSISTANT_IDENTITY_SETTING));
  }

  /** Changed outside the settings page: on the person's words in a conversation. The page's next write is told of it by the revision. */
  saveIdentity(actor: string, identity: AssistantIdentity) { this.atomic(true, () => this.set(actor, "identity", JSON.stringify(checkedIdentity(identity)))); }

  picture(actor: string) {
    return checkedPicture(this.effectiveValue(actor, ASSISTANT_PICTURE_SETTING));
  }

  private snapshot(actor: string, key: string): SettingSnapshot {
    const { name, check, ...kept } = preference(key), row = this.row(actor, name), revision = String(row?.revision ?? 0);
    const observed = { key, revision, layer_revisions: { personal: revision } }, fallback = kept.fallback();
    if (!row || this.get(actor, "inherited/" + name) === revision) return { ...observed, state: "ok", layers: { provider_default: fallback } };
    try {
      const value: JsonValue = JSON.parse(String(row.value));
      check(value);
      return { ...observed, state: "ok", layers: { provider_default: fallback, personal: value } };
    } catch { return { key, revision, state: "unavailable", reason: readWorkbenchText("common.error.conflict") }; }
  }

  transaction<R>(scope: SettingsOwnerScope, run: (tx: SettingsTransaction) => R): R {
    const actor = scope.actor_id;
    const receiptKey = ({ key, layer, request_id }: SettingsRequestIdentity) => assistantReceiptPrefix(scope.project_id) + JSON.stringify([key, layer, request_id]);
    return this.atomic(true, () => run({
      readCurrent: key => {
        const current = this.snapshot(actor, key);
        if (current.state === "unavailable") throw assistantErrors.state("Cannot read the stored assistant preference", { key: "common.error.conflict" });
        return current;
      },
      readReceipt: identity => { const raw = this.get(actor, receiptKey(identity)); return raw ? JSON.parse(raw) as SettingsWriteReceipt : undefined; },
      writeChange: ({ key, change }) => {
        const { name, fallback, check } = preference(key);
        if ("set" in change) check(change.set);
        this.set(actor, name, JSON.stringify("set" in change ? change.set : fallback()));
        if ("inherit" in change) this.set(actor, "inherited/" + name, String(this.row(actor, name)!.revision));
      },
      saveReceipt: (identity, receipt) => this.set(actor, receiptKey(identity), JSON.stringify(receipt)),
    }));
  }
}

export const LOOKBACK_DEFAULT = { count: 48, unit: "hours" } as const;

const unitHours = { hours: 1, days: 24, weeks: 168 } as const;

export function lookbackHours(value: JsonValue): number {
  if (!isRecord(value) || typeof value.unit !== "string" || !Object.hasOwn(unitHours, value.unit)
    || typeof value.count !== "number" || !Number.isSafeInteger(value.count) || value.count < 1)
    throw assistantErrors.setting_invalid("Invalid lookback period", { key: "workbench.assistant.error.lookback" });
  const hours = value.count * unitHours[value.unit as keyof typeof unitHours];
  if (!Number.isSafeInteger(hours * 3_600_000) || hours * 3_600_000 > 8.64e15) throw assistantErrors.setting_invalid("Lookback period exceeds date range", { key: "workbench.assistant.error.lookback-range" });
  return hours;
}

export const assistantSettingActions = defineSettingsActions({
  scope: "home",
  readAudiences: ["user"],
  read: { capability_id: "assistant.preferences.read", 
    title: "Read assistant preferences", description: "Let the person inspect their assistant preferences, their effective source and current revision.", permissions: [] },
  write: { capability_id: "assistant.preferences.write", effect: "local_write",
    title: "Update assistant preferences", description: "Set or reset assistant preferences using the revision viewed by the person.", permissions: [] },
});

const declaration: SettingsDeclaration = {
  entries: [
    { key: LOOKBACK_KEY, title: { key: "workbench.settings-assistant.lookback" }, layers: ["personal"], consequence: ["reach"],
      schema: { type: "object", required: ["count", "unit"], properties: {
        count: { type: "integer", minimum: 1 }, unit: { type: "string", enum: ["hours", "days", "weeks"] } } } },
    { key: ASSISTANT_BUDGET_SETTING, title: { key: "workbench.settings-assistant.budgets" }, layers: ["personal"], schema: assistantBudgetSchema },
    { key: ASSISTANT_PROACTIVE_SETTING, title: { key: "workbench.settings-assistant.proactive" }, layers: ["personal"], consequence: ["reach"], schema: assistantProactiveSchema },
    { key: ASSISTANT_IDENTITY_SETTING, title: { key: "workbench.settings-assistant.identity" }, layers: ["personal"], schema: assistantIdentitySchema },
    { key: ASSISTANT_PICTURE_SETTING, title: { key: "workbench.settings-assistant.picture" }, layers: ["personal"], schema: assistantPictureSchema },
  ],
  read: { capability_id: assistantSettingActions.read.capability_id },
  write: { capability_id: assistantSettingActions.write.capability_id },
};

export const assistantSettingOwner = { provider_id: "system.assistant-settings", settings_entries: declaration };

const refusal = assistantErrors.scope("Only the person may manage assistant preferences", { key: "workbench.assistant.error.preferences-owner" });

function availability(caller: ActionCallContext) {
  if (!isDirectLocalPerson(caller))
    return { available: false, code: refusal.code, kind: refusal.kind, reason: refusal.message, text_key: refusal.text_key } as const;
  return { available: true } as const;
}

export function assistantSettingsProvider(store: () => AssistantStore): ActionProviderRegistration {
  const bound = bindSettingsHandlers(assistantSettingActions, declaration, {
    owner_id: assistantSettingOwner.provider_id, errors: assistantErrors,
    read: (scope, keys) => store().preferences.read(scope.actor_id, keys),
    transaction: (scope, run) => store().preferences.transaction(scope, run),
  });
  const handlers: ActionHandlerBinding[] = Object.values(bound).map(binding => ({
    ...binding, availability, handle(caller, input) { if (!availability(caller).available) throw refusal; return binding.handle(caller, input); },
  }));
  return { provider: { provider_id: assistantSettingOwner.provider_id, kind: "system", title: "Assistant preferences", title_text: { owner: "workbench", key: "workbench.provider.assistant-settings" } },
    definitions: Object.values(assistantSettingActions), handlers };
}
