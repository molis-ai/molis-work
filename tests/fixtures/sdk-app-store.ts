/**
 * An App's own rows in the SDK's storage, addressed the way its Runtime addresses them (`<appId>~<kind>`), read and written
 * through the Host. The Runtime no longer hands out its raw store, so a test that plants a row the public API cannot write (a
 * historical shape, a corrupted body) or checks a row's exact bytes goes through the Host the Runtime itself stands on.
 */
interface HostStorageLike {
  get(input: { kind: string; id: string }): Promise<any>;
  list(input: { kind: string; limit?: number; cursor?: string }): Promise<{ records: any[]; cursor?: string }>;
  commit(input: { kind: string; id: string; expectedVersion: number; metadata: Record<string, unknown>; secureBody?: Uint8Array }): Promise<any>;
  readSecure(input: { kind: string; id: string }): Promise<Uint8Array>;
}

export function appStore(host: { readonly storage: HostStorageLike }, appId: string) {
  const kind = (name: string) => `${appId}~${name}`;
  return {
    get: (input: { kind: string; id: string }) => host.storage.get({ ...input, kind: kind(input.kind) }),
    async list(input: { kind: string; limit?: number; cursor?: string }) {
      const page = await host.storage.list({ ...input, kind: kind(input.kind) });
      return { ...page, records: page.records.map(record => ({ ...record, kind: input.kind })) };
    },
    commit: (input: { kind: string; id: string; expectedVersion: number; metadata: Record<string, unknown>; secureBody?: Uint8Array }) =>
      host.storage.commit({ ...input, kind: kind(input.kind) }),
    readSecure: (input: { kind: string; id: string }) => host.storage.readSecure({ ...input, kind: kind(input.kind) }),
  };
}

/**
 * The storage id of a memory row in the SDK's row registry: the registry scope (`owner.<scope>-<owner>`), prefixed by its length
 * in base 36 so dotted scopes and dotted row ids never run together, then the row id.
 */
export function memoryRowId(memoryOwner: string, rowId: string): string {
  const scope = `owner.${memoryOwner}`;
  return `${scope.length.toString(36)}.${scope}.${rowId}`;
}
