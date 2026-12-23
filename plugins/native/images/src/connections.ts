import { isImageModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PersonSettingDeclaration, PluginPersonSettingsClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ImageConnection } from "./contract.js";
import { imagesErrors } from "./providers.js";

/**
 * One image service as the person set it up: no key and no account (the person connects one on the platform's connection card, which
 * pins it to the service's address), and whether its removal is still under way.
 */
export type StoredConnection = Pick<ImageConnection, "id" | "name" | "model" | "api_format" | "base_url" | "created_at" | "updated_at"> & {
  deleting?: true;
};

/**
 * Service descriptions follow the person across devices. A removal under way refers to the local binding and stays on this device.
 * Every partition where Images is enabled sees the same services; jobs and pictures belong to that partition.
 */
export const IMAGES_CONNECTIONS_SETTING = "connections";
const LOCAL_DELETES = "pending_deletes";
export const IMAGES_PERSON_SETTINGS: readonly PersonSettingDeclaration[] = [
  { key: IMAGES_CONNECTIONS_SETTING, kind: "preference", portable: true },
  { key: LOCAL_DELETES, kind: "connection_ref" },
];

/**
 * Reads and writes the services through `services.personSettings`, which answers only the person and this installation's own background
 * (S-person-settings-private). A generation an Agent or a workflow starts still needs its service's address and model: those come from the
 * last list this instance read for the person or itself (`known`), so such a caller is given none of the settings, only the job they start.
 */
export class ImagesConnections {
  private known: StoredConnection[] = [];
  private current: () => boolean = () => false;

  constructor(private readonly settings: PluginPersonSettingsClient) {}

  /** The services, read again for the person or this instance; refused for anyone else. */
  list(): StoredConnection[] {
    const snapshot = this.settings.snapshot();
    this.current = snapshot.current;
    this.known = joined(snapshot.records);
    return this.known.map(connection => ({ ...connection }));
  }

  /** The services this instance last read, for a caller that may not read them (an Agent's generation). */
  remembered(): StoredConnection[] { return this.current() ? this.known.map(connection => ({ ...connection })) : []; }

  /** The service by id: read again when the caller may, otherwise as last read. */
  get(id: string, fresh: boolean): StoredConnection | null {
    return (fresh ? this.list() : this.remembered()).find(connection => connection.id === id) ?? null;
  }

  /** Read whether the caller may, as `get` does: a refusal only means the remembered list is used. */
  tryList(): StoredConnection[] {
    try { return this.list(); } catch (error) {
      if (error instanceof ActionError && error.code === "actions.forbidden") return this.remembered();
      throw error;
    }
  }

  /**
   * Several changes to the list as one write of the setting, refused when another wrote it in between (`actions.conflict`): a service and the
   * removal planned with it are kept together or not at all, as one transaction kept them when they were rows.
   */
  batch<T>(apply: (changes: ImagesConnectionChanges) => T): T {
    const records = this.settings.list();
    const record = records.find(row => row.key === IMAGES_CONNECTIONS_SETTING);
    const privateRecord = records.find(row => row.key === LOCAL_DELETES);
    let next = joined(records), changed = false;
    const edit = (change: (list: StoredConnection[]) => StoredConnection[]) => {
      next = change(next);
      changed = true;
    };
    const result = apply({
      save: connection => edit(list => {
        const kept = list.find(item => item.id === connection.id);
        return kept ? list.map(item => item.id === connection.id ? { ...connection, ...(item.deleting ? { deleting: true as const } : {}) } : item) : [...list, connection];
      }),
      planDelete: id => edit(list => list.map(item => item.id === id ? { ...item, deleting: true as const } : item)),
      delete: id => edit(list => {
        if (!list.some(item => item.id === id)) throw imagesErrors.not_found("Image service to delete not found", { key: "images.error.service-not-found" });
        return list.filter(item => item.id !== id);
      }),
    });
    if (!changed) return result;
    const services = next.map(withoutDeleting);
    const deletes = next.flatMap(item => item.deleting ? [item.id] : []);
    const updates = [];
    if (JSON.stringify(record?.value) !== JSON.stringify({ services }))
      updates.push({ key: IMAGES_CONNECTIONS_SETTING, value: { services }, expected_revision: record?.revision ?? null });
    if (JSON.stringify(privateRecord?.value ?? []) !== JSON.stringify(deletes))
      updates.push({ key: LOCAL_DELETES, value: deletes, expected_revision: privateRecord?.revision ?? null });
    this.settings.setMany(updates);
    this.list();
    return result;
  }
}

function joined(records: readonly ReturnType<PluginPersonSettingsClient["list"]>[number][]): StoredConnection[] {
  const record = records.find(row => row.key === IMAGES_CONNECTIONS_SETTING);
  const services = record?.portable ? parse(record.value) : [];
  const deletes = records.find(row => row.key === LOCAL_DELETES)?.value;
  if (!Array.isArray(deletes)) return services;
  return services.map(item => deletes.includes(item.id) ? { ...item, deleting: true as const } : item);
}

/** The changes one `batch` makes to the person's services before its one write. */
export interface ImagesConnectionChanges {
  save(connection: StoredConnection): void;
  /** The service is being removed: unusable from now on, until its binding is gone and it is deleted. */
  planDelete(id: string): void;
  delete(id: string): void;
}

function withoutDeleting(connection: StoredConnection): StoredConnection {
  const { deleting: _deleting, ...rest } = connection;
  return rest;
}

/** What the setting holds, checked as Images checks its own input: anything else reads as no services. */
function parse(value: unknown): StoredConnection[] {
  const services = value && typeof value === "object" && Array.isArray((value as { services?: unknown }).services) ? (value as { services: unknown[] }).services : [];
  return services.flatMap(item => {
    const row = item as Record<string, unknown>;
    if (!row || typeof row !== "object" || [row.id, row.name, row.base_url, row.model, row.created_at, row.updated_at].some(field => typeof field !== "string")
      || !isImageModelApiFormat(row.api_format)) return [];
    return [{ id: String(row.id), name: String(row.name), api_format: row.api_format, base_url: String(row.base_url), model: String(row.model),
      created_at: String(row.created_at), updated_at: String(row.updated_at) }];
  });
}
