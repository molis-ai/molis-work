import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorBody, type ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";
import { lstatOrNull, statOrNull } from "@molis-ai/molis-work-host-base";

// ── Request-local confirmation authority ─────────────────────────────────────

/** Request-local admission. A shared installation owner never stores the current account. */
export interface ConfirmationAuthority { current(): void; effect(): void }
export const unboundConfirmation: ConfirmationAuthority = { current() {}, effect() {} };

// ── Installer error codes & failure serialization ────────────────────────────

/** Receipts keep the refusal, never the diagnostic, configuration contents or the writer's language. */
export type InstallerFailure = Pick<ActionErrorBody, "code" | "text_key" | "text_args">;

export function installerFailure(error: unknown): InstallerFailure {
  const failure = actionErrorBody(error);
  return { code: failure.code, text_key: failure.text_key, text_args: failure.text_args };
}

const runtimeErrors = defineErrorCodes("installer", {
  config_invalid: "invalid",
  installation_invalid: "invalid",
  receipt_invalid: "invalid",
  unsupported: "invalid",
});
const homeErrors = defineErrorCodes("installer.home", {
  busy: "conflict",
  not_directory: "invalid",
  unknown_file: "invalid",
});
const releaseErrors = defineErrorCodes("installer.release", {
  conflict: "invalid",
});
const serviceErrors = defineErrorCodes("installer.service", {
  command_failed: "invalid",
  conflict: "invalid",
  plan_missing: "invalid",
  plan_stale: "invalid",
  unsupported: "invalid",
});
const sourceErrors = defineErrorCodes("installer.source", {
  asset_missing: "invalid",
  build_stale: "invalid",
  invalid: "invalid",
});
const uninstallErrors = defineErrorCodes("installer.uninstall", {
  conflict: "invalid",
  plan_missing: "invalid",
  plan_stale: "invalid",
  purge_confirmation_required: "invalid",
  step_failed: "invalid",
});
const versionErrors = defineErrorCodes("installer.version", {
  invalid: "invalid",
});

/** Installer refusals keep the current code and default transport classification. */
export const installerErrors = {
  "installer.config_invalid": runtimeErrors.config_invalid,
  "installer.installation_invalid": runtimeErrors.installation_invalid,
  "installer.receipt_invalid": runtimeErrors.receipt_invalid,
  "installer.unsupported": runtimeErrors.unsupported,
  "installer.home.busy": homeErrors.busy,
  "installer.home.not_directory": homeErrors.not_directory,
  "installer.home.unknown_file": homeErrors.unknown_file,
  "installer.release.conflict": releaseErrors.conflict,
  "installer.service.command_failed": serviceErrors.command_failed,
  "installer.service.conflict": serviceErrors.conflict,
  "installer.service.plan_missing": serviceErrors.plan_missing,
  "installer.service.plan_stale": serviceErrors.plan_stale,
  "installer.service.unsupported": serviceErrors.unsupported,
  "installer.source.asset_missing": sourceErrors.asset_missing,
  "installer.source.build_stale": sourceErrors.build_stale,
  "installer.source.invalid": sourceErrors.invalid,
  "installer.uninstall.conflict": uninstallErrors.conflict,
  "installer.uninstall.plan_missing": uninstallErrors.plan_missing,
  "installer.uninstall.plan_stale": uninstallErrors.plan_stale,
  "installer.uninstall.purge_confirmation_required": uninstallErrors.purge_confirmation_required,
  "installer.uninstall.step_failed": uninstallErrors.step_failed,
  "installer.version.invalid": versionErrors.invalid,
};

// ── Shared atomic file & digest primitives ───────────────────────────────────

export function digest(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function replaceTextFile(filePath: string, contents: string | null, mode?: number, assertCurrent: () => void = () => {}): Promise<Stats | null> {
  assertCurrent();
  if (contents == null) {
    await fs.rm(filePath, { force: true });
    return null;
  }
  return writeAtomic(filePath, contents, mode, assertCurrent);
}

export async function writeAtomic(filePath: string, contents: string, mode?: number, assertCurrent: () => void = () => {}): Promise<Stats> {
  assertCurrent();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  assertCurrent();
  const temporaryPath = `${filePath}.tmp-${randomUUID()}`;
  const permissions = mode == null ? undefined : mode & 0o777;
  await fs.writeFile(temporaryPath, contents, permissions == null ? undefined : { mode: permissions });
  try {
    // The creation mode passes through the process umask; a retained original permission is set exactly (BL-tests-umask).
    if (permissions != null) await fs.chmod(temporaryPath, permissions);
    assertCurrent();
    const identity = await fs.lstat(temporaryPath); assertCurrent();
    await fs.rename(temporaryPath, filePath);
    return identity;
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
    && left.size === right.size && left.mtimeMs === right.mtimeMs;
}

export async function textWriteMatches(filePath: string, contents: string | null, identity: Stats | null): Promise<boolean> {
  const state = await lstatOrNull(filePath);
  if (contents === null) return !state;
  if (!state?.isFile() || !identity || !sameFile(state, identity)) return false;
  let file;
  try { file = await fs.open(filePath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW); }
  catch (error) { if (["ENOENT", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return false; throw error; }
  try {
    if (!sameFile(await file.stat(), identity) || await file.readFile("utf8") !== contents) return false;
    const named = await lstatOrNull(filePath);
    return Boolean(named && sameFile(named, identity));
  } finally { await file.close(); }
}

export async function restoreTextSnapshot(filePath: string, before: string | null, after: string | null, identity: Stats | null, beforeWrite?: () => void): Promise<boolean> {
  if (!await textWriteMatches(filePath, after, identity)) return false;
  await replaceTextFile(filePath, before, identity?.mode, beforeWrite);
  return true;
}

export async function anyPathExists(paths: readonly string[]): Promise<boolean> {
  const states = await Promise.all(paths.map((filePath) => statOrNull(filePath)));
  return states.some((state) => state != null);
}

export async function canExecute(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
