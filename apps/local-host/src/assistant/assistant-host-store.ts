import { basename, dirname } from "node:path";
import { CONTEXT_LEDGER_HOME_TABLES, createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { NOTIFICATION_HOME_TABLES } from "@molis-ai/molis-work-service-notifications";
import type { LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { openHomeBlockDatabase, registerHomeTables } from "@molis-ai/molis-work-storage";
import { ASSISTANT_STORE_BASELINE } from "../home-plugin-store.js";
import { ledgerDatabase } from "../home-stores.js";
import { assistantIdentityChanged } from "./assistant-identity.js";
import { activePermissionService, homePermissionServiceFor } from "../permission-host.js";
import { type OpenRelationsLedger, ASSISTANT_STORE_NAME, AssistantStore, databaseFile, ASSISTANT_HOME_TABLES } from "@molis-ai/molis-work-service-assistant";

/** Its tables are part of the store's baseline (`ASSISTANT_STORE_BASELINE`). */
export const relationsLedger: OpenRelationsLedger = (db, options) => createContextLedger(ledgerDatabase(db), options);

/** The Assistant's store on a library this Host opened. Without a permission service of its own it asks that of the Home the library is in. */
export class HostAssistantStore extends AssistantStore {
  constructor(db: ReturnType<typeof openHomeBlockDatabase>, now?: () => Date, permissions?: () => LocalPermissionService | undefined) {
    const file = databaseFile(db), folder = file && dirname(file);
    const home = folder && (basename(folder) === ASSISTANT_STORE_NAME ? dirname(folder) : folder);
    super(db, { baseline: ASSISTANT_STORE_BASELINE, ledger: relationsLedger,
      permissions: () => permissions?.() ?? (home ? homePermissionServiceFor(home) : undefined) }, now);
  }
}

export interface SharedAssistantStore {
  (): AssistantStore;
  close(): void;
}

/** The serving Host and its entry points share one Assistant store and its change notifications. */
export function assistantStoreFor(home: string): SharedAssistantStore {
  const made = (created: AssistantStore) => { created.preferences.onChanged("identity", () => assistantIdentityChanged(home)); return created; };
  let store: AssistantStore | undefined;
  let closed = false;
  const open = (() => {
    if (closed) throw new Error("Assistant store is closed");
    return store ??= (registerHomeTables(CONTEXT_LEDGER_HOME_TABLES), registerHomeTables(NOTIFICATION_HOME_TABLES), made(new HostAssistantStore(openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES), undefined, () => activePermissionService(home) ?? homePermissionServiceFor(home))));
  }) as SharedAssistantStore;
  open.close = () => {
    closed = true;
    const current = store;
    store = undefined;
    current?.close();
  };
  return open;
}

