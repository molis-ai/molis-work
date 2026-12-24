import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineErrorCodes, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { SQLITE_BUSY_TIMEOUT_MS } from "../sqlite-connection.js";

const homeScope = new AsyncLocalStorage<string>();
/** Shared with `@molis-ai/molis-work-app-local-host` (`apps/local-host/src/cli-protocol.ts`, `R59-ERROR-01`): marks the explicit Home-entry startup refusal (`EACCES`/`ELOOP`). */
const HOME_ENTRY_ERROR = Symbol.for("molis.work.homeEntryError");

export const DEFAULT_HOME_DIRNAME = ".molis-work";
export const PROJECT_DATABASE_FILENAME = "molis-work.db";

export function readProductEnv(suffix: string, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  return environment[`MOLIS_WORK_${suffix}`]?.trim() || undefined;
}

/**
 * The Home as its real path, resolved here and nowhere else (S-11, user 2026-10-26): `--home`, MOLIS_WORK_HOME, the default and the
 * Host's scope all come through this, so the Home snapshot and the uninstall purge, which refuse a store path that is not its own
 * real path, work for a Home reached through a link. Only the Home's own path is resolved; a link inside the Home is still refused
 * where it is read. What does not exist yet stays as written, under the real path of the nearest directory that does.
 */
export function resolveHomeDirectory(candidate: string): string {
  const absolute = path.resolve(candidate), missing: string[] = [];
  for (let probe = absolute; ; probe = path.dirname(probe)) {
    try { return path.join(fs.realpathSync(probe), ...missing); } catch (error) {
      const failure = error as NodeJS.ErrnoException, code = failure.code;
      if (code === "EACCES" || code === "ELOOP") {
        // R59-ERROR-01: startup also has a native stderr exit. Keep the original exception, system diagnosis and recovery flags.
        const denied = code === "EACCES";
        Object.assign(failure, { text_key: denied ? "workbench.storage.error.folder-permission" : "workbench.storage.error.folder-loop", text_args: { path: absolute } });
        Object.defineProperty(failure, HOME_ENTRY_ERROR, { value: true });
        const check = denied ? "Check directory and parent permissions" : "Check for circular or excessive symbolic links";
        failure.message = `Cannot resolve Home ${JSON.stringify(absolute)}. ${check} or set --home or MOLIS_WORK_HOME.\n${failure.message}`;
      }
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      const parent = path.dirname(probe);
      if (parent === probe) return absolute;
      missing.unshift(path.basename(probe));
    }
  }
}

/** Explicit host context inherited by async work, without changing process.env. */
export function runWithMolisWorkHome<T>(homeDirectory: string, operation: () => T): T {
  return homeScope.run(resolveHomeDirectory(homeDirectory), operation);
}

/** Current Host-scoped Home set by `runWithMolisWorkHome`, or undefined outside an explicit scope. */
export function scopedMolisWorkHome(): string | undefined {
  return homeScope.getStore();
}

/**
 * The Home of someone who set none. A test that reaches it stops here instead of opening the person's real Home: `node --test` sets
 * NODE_TEST_CONTEXT, and the processes a test starts inherit it. Under a HOME of its own the default is the test's, so it is allowed.
 */
function defaultHomeDirectory(): string {
  const userHome = os.homedir();
  if (process.env.NODE_TEST_CONTEXT && resolveHomeDirectory(userHome) === resolveHomeDirectory(os.userInfo().homedir)) {
    throw new Error("This test would open the real Molis Work Home because it names none. Give the test its own Home, or run it with "
      + "`node scripts/run-tests.mjs <file>`, which makes one (or set MOLIS_WORK_HOME to a temporary directory and MOLIS_WORK_SECRET_BACKEND=file).");
  }
  return path.join(userHome, DEFAULT_HOME_DIRNAME);
}

export function resolveMolisWorkHome(): string {
  const scoped = homeScope.getStore();
  if (scoped) return scoped;
  return resolveHomeDirectory(readProductEnv("HOME") ?? defaultHomeDirectory());
}

export function resolveProjectDatabaseFile(directory: string): string {
  return path.join(directory, PROJECT_DATABASE_FILENAME);
}

/**
 * The Home's platform security directory: the SecretStore's `secrets.json`, its lock and file key, and the sealed evidence bodies
 * (`evidence/`). It is the platform's, not a plugin's (BL-b44-feed-home-dir-and-styles).
 */
export const HOME_SECURITY_DIRNAME = "security";


export function resolveHomeSecurityDirectory(): string {
  return path.join(resolveMolisWorkHome(), HOME_SECURITY_DIRNAME);
}

/** Flush a finished file, or a directory whose entries just changed. */
export function syncPath(target: string): void {
  const descriptor = fs.openSync(target, "r");
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

/**
 * `durable`: survives a power loss as well as a crash, for records a later run depends on. The temporary file is created exclusively and synced
 * through its own descriptor; a missing parent is created and its own parent synced first. An error after the rename leaves the new target for its
 * owner to reconcile.
 */
export function atomicWriteFileSync(
  targetPath: string,
  data: string | Buffer,
  options: { mode?: number; durable?: boolean } = {},
): void {
  const mode = options.mode ?? 0o600;
  const directory = path.dirname(targetPath);
  if (!options.durable) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  else if (!fs.existsSync(directory)) { fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); syncPath(path.dirname(directory)); }
  const temporaryPath = path.join(
    directory,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`,
  );
  let created = false;
  try {
    if (options.durable) {
      const file = fs.openSync(temporaryPath, "wx", mode); created = true;
      try { fs.writeFileSync(file, data); fs.fchmodSync(file, mode); fs.fsyncSync(file); }
      finally { fs.closeSync(file); }
    } else fs.writeFileSync(temporaryPath, data, { mode });
    fs.renameSync(temporaryPath, targetPath);
    if (options.durable) syncPath(directory);
    else fs.chmodSync(targetPath, mode);
  } catch (error) {
    try {
      if (!options.durable || created) fs.unlinkSync(temporaryPath);
    } catch {
      // After rename, the new target may already exist. Never roll it back on an
      // unconfirmed directory sync; its owner must reconcile before more effects.
    }
    throw error;
  }
}

/** The name `atomicWriteFileSync` stages under. One left behind by a process that ended before the rename belongs to nobody. */
export const ATOMIC_WRITE_STAGING_NAME = /^\..+\.\d+\.\d{13}\.[0-9a-f]{8}\.tmp$/u;

/** Cross-process file mutex. SQLite releases a crashed holder; no stale-lock guessing or reaping. */
export function withFileLock<T>(filename: string, operation: () => T): T {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  let db: DatabaseSync | undefined, begun = false;
  try {
    db = new DatabaseSync(filename);
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`); db.exec('BEGIN IMMEDIATE;'); begun = true;
    const result = operation(); requireSynchronous(result, 'Conditional file commit must be synchronous');
    db.exec('COMMIT;'); begun = false; return result;
  } catch (error) {
    if (begun && db) try { db.exec('ROLLBACK;'); } catch { /* SQLite may already have rolled back. */ }
    throw error;
  } finally {
    if (db) try { db.close(); } catch { /* The operation's original outcome is preserved. */ }
  }
}

const documentErrors = defineErrorCodes('storage', { document_invalid: 'invalid' });
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Opaque owner document. The trusted composition chooses the path; no business format or Home discovery here. */
export function createAtomicFileDocument(filename: string, authorize: () => void, options: { durable?: boolean } = {}): {
  read(): string | null;
  revision(): string;
  compareAndSet(expected: string | null, value: string): boolean;
  compareAndSetChecked(expected:string|null,value:string,validate:()=>void):boolean;
  withReadLock<R>(read:(current:string|null)=>R):R;
} {
  const target = path.resolve(filename), lock = target + '.lock.sqlite';
  const regular = (name: string) => {
    try {
      const stat = fs.lstatSync(name);
      if (!stat.isFile() || stat.isSymbolicLink()) throw documentErrors.document_invalid('Document path is not a regular file', { key: 'common.error.invalid' });
      return true;
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const read = () => {
    authorize(); if (!regular(target)) return null;
    try { return utf8.decode(fs.readFileSync(target)); }
    catch (error) {
      if (error instanceof TypeError) throw documentErrors.document_invalid('Document contains invalid UTF-8', { key: 'common.error.invalid' });
      throw error;
    }
  };
  const replace=(expected:string|null,value:string,validate?:()=>void)=>{
    authorize();
    if ((expected !== null && typeof expected !== 'string') || typeof value !== 'string') throw documentErrors.document_invalid('Invalid document value', { key: 'common.error.invalid' });
    if(utf8.decode(Buffer.from(value,'utf8'))!==value)throw documentErrors.document_invalid('Document contains invalid Unicode', { key: 'common.error.invalid' });
    regular(lock);
    return withFileLock(lock,()=>{
      authorize();if(read()!==expected)return false;validate?.();authorize();atomicWriteFileSync(target,value,options);return true;
    });
  };
  return {
    read, revision() {
      authorize();
      const st = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (!st) return 'absent';
      if (!st.isFile()) throw documentErrors.document_invalid('Document path is not a regular file', { key: 'common.error.invalid' });
      return [st.dev, st.ino, st.size, st.ctimeNs, st.mtimeNs].join('/');
    }, compareAndSet:(expected,value)=>replace(expected,value),
    compareAndSetChecked:(expected,value,validate)=>replace(expected,value,validate),
    withReadLock(inspect){authorize();regular(lock);return withFileLock(lock,()=>{const result=inspect(read());authorize();return result;});},
  };
}
