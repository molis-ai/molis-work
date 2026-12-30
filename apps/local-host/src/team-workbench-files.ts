import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFileSync, syncPath } from "@molis-ai/molis-work-storage";
import { PERSONAL_SPACE_DIRECTORY } from "@molis-ai/molis-work-module-projects";

const folder = (home: string) => join(home, "team-workbench");
function safe(path: string, directory: boolean): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || realpathSync(path) !== path) throw new Error("SPACE_DIRECTORY_UNSAFE");
  return true;
}
function ensure(path: string) {
  if (!safe(path, true)) {
    mkdirSync(path, { mode: 0o700 });
    syncPath(dirname(path));
  }
}
export function deskIdentity(status: {membershipId: string; workbenchEpoch: number}) {
  return JSON.stringify([status.membershipId, status.workbenchEpoch]);
}
export function deskMember(home: string): string | undefined {
  const path = join(folder(home), "membership");
  if (!safe(folder(home), true) || !safe(path, false)) return;
  return readFileSync(path, "utf8");
}
export function bindDeskMember(home: string, member: string) {
  if (!member || !safe(home, true)) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  const current = deskMember(home);
  if (current === member) return;
  if (current !== undefined) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  ensure(folder(home));
  atomicWriteFileSync(join(folder(home), "membership"), member, { durable: true });
}

export type WorkProduct = {
  item: string; title: string; content: string; revision: number; kind: string;
  replaces?: {item: string; operationId: string}; trashed?: number | boolean; source?: string; operationId?: string; updated?: number;
};
export function deskFiles(home: string, member: string, check: () => void) {
  function root(kind: "pending" | "cache") {
    check();
    if (deskMember(home) !== member) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    const dir = join(folder(home), kind);
    ensure(dir);
    return dir;
  }
  function path(kind: "pending" | "cache", id: string) {
    if (!/^[a-zA-Z0-9_-]{1,96}$/u.test(id)) throw new Error("INVALID_WORK_PRODUCT");
    return join(root(kind), id + ".json");
  }
  function get(kind: "pending" | "cache", id: string): WorkProduct | undefined {
    const file = path(kind, id);
    if (!safe(file, false)) return;
    const row = JSON.parse(readFileSync(file, "utf8")) as WorkProduct;
    if (row.item !== id) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    return row;
  }
  function put(kind: "pending" | "cache", row: WorkProduct) {
    const file = path(kind, row.item);
    safe(file, false);
    atomicWriteFileSync(file, JSON.stringify(row), { durable: true });
  }
  return {
    get, put,
    list(kind: "pending" | "cache") {
      return readdirSync(root(kind)).filter(file => file.endsWith(".json")).map(file => get(kind, file.slice(0,-5))!);
    },
    ack(row: WorkProduct) {
      const pending = get("pending",row.item);
      if (!row.operationId || pending?.operationId !== row.operationId) return;
      const {replaces,operationId: _operation, ...content} = row;
      put("cache", { ...content, revision: row.revision + 1 });
      if (replaces && replaces.item !== row.item && get("pending",replaces.item)?.operationId === replaces.operationId)
        unlinkSync(path("pending",replaces.item));
      unlinkSync(path("pending",row.item));
      syncPath(root("pending"));
    },
  };
}

// This directory is outside all selectable Homes. An old queue can never be
// replayed by a later membership, even if the same user rejoins the same team.
export function isolateDesk(home: string, marker: string) {
  const outbox = join(folder(home),"pending");
  const native = join(home, PERSONAL_SPACE_DIRECTORY);
  if (!safe(outbox,true) && !safe(native,true)) return;
  const held = join(dirname(home),".held-workbench-" + randomUUID());
  ensure(held);
  const member = deskMember(home);
  atomicWriteFileSync(join(held,"scope.json"), JSON.stringify({ team: marker, member }), { durable: true });
  for (const [name,source] of [["pending",outbox],["partition",native]] as const) {
    if (!safe(source,true) || (source === outbox && !readdirSync(source).length)) continue;
    renameSync(source, join(held,name));
    syncPath(held); syncPath(dirname(source));
  }
}
