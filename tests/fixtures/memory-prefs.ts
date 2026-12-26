import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryPrefs, MemoryPrefsChange, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller, MemoryService } from "@molis-ai/molis-work-service-memory";
import { completePrefs, MEMORY_SETTING_KEYS, memorySettingActions, PERSONAL_PREFS_KEY, projectPrefsKey, savePreferenceLayer } from "../../horizontal/memory/dist/preferences.js";

const NAMED = {
  off: { enabled: false },
  manual: { enabled: true, task_recall: false, form: false, auto: false },
  reviewed: { enabled: true, task_recall: true, form: true, auto: false },
  assisted: { enabled: true, task_recall: true, form: true, auto: true },
} satisfies Record<string, MemoryPrefsChange>;
type Change = MemoryPrefsChange | keyof typeof NAMED;
const switches = (change: Change): MemoryPrefsChange => typeof change === "string" ? NAMED[change] : change;

interface Client { invoke<Input, Output>(action: ActionDefinition<Input, Output>, input: Input): Promise<Output> }
type Scoped = { scope?: MemoryScope };

/** The person's switches of one scope, through the action their settings page reads. */
export async function readMemoryPrefs(client: Client, { scope = "personal" }: Scoped): Promise<{ prefs: MemoryPrefs; revision: string }> {
  const [setting] = (await client.invoke(memorySettingActions.read, { keys: [MEMORY_SETTING_KEYS[scope]] })).values;
  assert.ok(setting?.state === "ok");
  return { prefs: setting.value as unknown as MemoryPrefs, revision: setting.revision };
}

/** What the settings page sends when the person moves a switch. */
export function memoryPrefsRequest(scope: MemoryScope, { prefs, revision }: { prefs: MemoryPrefs; revision: string }, change: Change) {
  return { key: MEMORY_SETTING_KEYS[scope], layer: scope, expected_revision: revision, request_id: randomUUID(), change: { set: { ...prefs, ...switches(change) } } } as const;
}

export async function changeMemoryPrefs(client: Client, { scope = "personal", prefs, preset }: Scoped & { prefs?: MemoryPrefsChange; preset?: keyof typeof NAMED }): Promise<{ prefs: MemoryPrefs }> {
  await client.invoke(memorySettingActions.write, memoryPrefsRequest(scope, await readMemoryPrefs(client, { scope }), preset ?? prefs ?? {}));
  return readMemoryPrefs(client, { scope });
}

/** The same through a page's own requests. */
export async function changeMemoryPrefsByPage(ask: (path: string, body?: object) => Promise<unknown>, scope: MemoryScope, change: Change, base = ""): Promise<void> {
  const { prefs, preference_setting } = await ask(`${base}/api/memory/choices?scope=${scope}`) as { prefs: MemoryPrefs; preference_setting: { revision: string } };
  await ask(`${base}/api/memory/prefs`, memoryPrefsRequest(scope, { prefs, revision: preference_setting.revision }, change));
}

/** `changeMemoryPrefsByPage` over a Host fixture's own `call`. */
export const asked = (host: { call(project: string, path: string, body?: object): Promise<{ status: number; body: unknown }> }, project: string) => async (path: string, body?: object): Promise<unknown> => {
  const answer = await host.call(project, path, body);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
};

type Whose = Pick<MemoryCaller, "actor_id" | "project_id"> & Partial<MemoryCaller>;
const profileOf = ({ project_id }: Whose, scope: MemoryScope) => scope === "project" ? project_id! : null;

/** The switches a service without a Host goes by. */
export const prefsOf = (service: MemoryService, caller: Whose, scope: MemoryScope): { prefs: MemoryPrefs } =>
  ({ prefs: service.prefsFor(caller.actor_id, scope, profileOf(caller, scope)) });

export function savePrefs(service: MemoryService, caller: Whose, scope: MemoryScope, change: Change): { project_id: string | null; prefs: MemoryPrefs } {
  const project_id = profileOf(caller, scope), prefs = completePrefs(prefsOf(service, caller, scope).prefs, switches(change));
  savePreferenceLayer(service["ports"].ledger, caller.actor_id, project_id ? projectPrefsKey(project_id) : PERSONAL_PREFS_KEY, prefs, true);
  return { project_id, prefs };
}
