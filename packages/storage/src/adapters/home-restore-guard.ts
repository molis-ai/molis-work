import { lstatSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";

/** A technical barrier, never evidence that the journal itself is valid. */
export const HOME_RESTORE_JOURNAL = ".molis-home-restore.json";
const errors = defineErrorCodes("storage.owner", { recovery_required: "unavailable" });

/**
 * Where a pending restore's journal can be for this storage directory: its own Home's, and, for a signed-in account's Home under
 * `<Home>/spaces/<id>/`, the enclosing Home's too (a whole-Home restore swaps the account's Home with it).
 */
function journalDirectories(storageDirectory: string): string[] {
  const space = dirname(storageDirectory), spaces = dirname(space);
  if (basename(dirname(spaces)) === "teams") {
    return [storageDirectory, join(dirname(dirname(spaces)), basename(storageDirectory))];
  }
  return basename(spaces) === "spaces" ? [storageDirectory, join(dirname(spaces), basename(storageDirectory))] : [storageDirectory];
}

/** Every kind of pending node blocks normal startup; only the restore owner interprets its contents. */
export function assertNoPendingHomeRestore(storageDirectory: string): void {
  if (journalDirectories(storageDirectory).some(directory => lstatSync(join(directory, HOME_RESTORE_JOURNAL), { throwIfNoEntry: false }))) {
    throw errors.recovery_required("此 Home 有未完成的离线恢复；请保持其他入口关闭并运行 molis-work home restore --recover");
  }
}
