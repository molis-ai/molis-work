import { promises as fs, type Stats } from "node:fs";
import type { Server } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import type { ExternalToolPath } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";

// ---- Host process identity ---------------------------------------------------------------------------------------------

/**
 * What the running Host process is: which application it ships as and the Home a call that names none is served from. The Host provides them once,
 * when its Home resolution loads (`apps/local-host/src/product-home.ts`); what sits below the Host (computer use refusing to act on the
 * application itself or inside the Home, reading materials finding its native helper) reads them here, without reading the Host's release
 * configuration or knowing its layout.
 */
export interface HostProcess {
  /** The bundle identifier the application ships under (`release-profiles.json` → `application.identifier`). */
  readonly applicationIdentifier: string;
  /** The Home the current request or background work runs in, else the configured one, as its real path (`resolveConfiguredHome()`), read at each call. */
  configuredHome(): string;
  /** Where the application's own native helpers lie (`apps/local-host/native`, beside the Host's `dist` in every layout), read at each call. */
  nativeDirectory(): string;
}

let provided: HostProcess | undefined;

export function provideHostProcess(process: HostProcess): void {
  provided = process;
}

export function hostProcess(): HostProcess {
  if (!provided) throw new Error("Host process facts are not provided: the Host provides them when its Home resolution loads (product-home)");
  return provided;
}

// ---- Host endpoint port registry (S-44) --------------------------------------------------------------------------------

/**
 * The TCP ports this Host process answers on or owns, by count (two servers can share a number across their lifetimes, never at the
 * same moment, but a release must not drop another's entry). A plugin allowed to read pages on this machine (`materials:fetch_local`)
 * is refused these: the Host's own web entry is not "a page on this machine" a plugin may fetch, whatever address the number is
 * written with. The side panel's browser has no port to refuse: the Host drives it over pipes. Only listeners this process knows of are here; another Home's
 * Host and unrelated local programs are not (docs/system/SECURITY-INVARIANTS.md, local pages).
 */
const owned = new Map<number, number>();

/** Records `port` until the returned function is called (idempotent). */
export function trackHostPort(port: number): () => void {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return () => undefined;
  owned.set(port, (owned.get(port) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (owned.get(port) ?? 1) - 1;
    if (left > 0) owned.set(port, left); else owned.delete(port);
  };
}

/** Follows one server of this process: its port counts from the moment it listens until it closes. Call before `listen`; returns the server. */
export function trackHostListener<S extends Server>(server: S): S {
  let release: (() => void) | undefined;
  server.on("listening", () => {
    release?.();
    const address = server.address();
    release = address && typeof address === "object" ? trackHostPort(address.port) : undefined;
  });
  server.on("close", () => { release?.(); release = undefined; });
  return server;
}

/** Whether `port` is one this Host process serves or owns right now. */
export function isHostEndpointPort(port: number): boolean {
  return owned.has(port);
}

// ---- Host error codes --------------------------------------------------------------------------------------------------

/**
 * The Host's own error codes, every one `host.<reason>`: what the composition root, its HTTP edges and its project hosting raise
 * themselves, outside any one plugin. The kind is the sort of failure, and every edge turns it into the status (SDK `actionHttpStatus`).
 */
export const hostErrors = defineErrorCodes("host", {
  closed: "invalid",
  setting_conflict: "conflict",
  setting_invalid: "invalid",
  /** The caller's close deadline elapsed; the underlying resource cleanup and Home ownership continue. */
  close_timeout: "timeout",
  project_invalid: "invalid",
  /** The process that runs the Agent runtime finds no way in it to remove a deleted project's conversations: the step stays pending. */
  project_conversations_unremovable: "unavailable",
  project_identity_conflict: "invalid",
  project_closing: "invalid",
  /**
   * A request to the local web host failed its Host, Origin or control-token check. One code for every one of those checks, so the answer
   * never says which check failed (docs/system/SECURITY-INVARIANTS.md S-02, S-03, S-05).
   */
  request_refused: "forbidden",
  /** A `project://` reference that cannot be opened: it is not a safe relative path inside the project, or not a text file the Host may read. */
  project_reference_invalid: "invalid",
  /** The workspace or the file a `project://` reference names is not there. */
  project_reference_not_found: "not_found",
  /** The file a `project://` reference names is over the size the Host opens. */
  project_reference_too_large: "too_large",
  /**
   * The action gateway refused a plugin's call (S-15): it carries no caller the Host issued, or one that was withdrawn (the
   * installation stopped, was disabled, uninstalled or revoked, its project closed, the Host restarted).
   */
  plugin_caller_invalid: "forbidden",
  /** The caller the Host issued belongs to another person, project or installation than the call. */
  plugin_caller_mismatch: "forbidden",
  catalog_unavailable: "invalid",
  /** A part of a request path that is not valid percent-encoding: the caller's mistake, never a Host fault. */
  request_path_invalid: "invalid",
  /** A service this composition starts on first use was not supplied: the caller learns which piece is missing (BL-221). */
  /** The project connection catalog was not composed; nothing can be refreshed through it (BL-221). */
  project_connection_unavailable: "unavailable",
  /** The project selection is committed; a related Runtime switch still needs reconciliation. */
  project_plugins_refresh_failed: "unavailable",
  /** The Agent runtime was never started, so its write checkers cannot be read (BL-221). */
  agent_runtime_unavailable: "unavailable",
  /** The runtime's inference client was not composed (BL-221). */
  inference_unavailable: "unavailable",
});

// ---- Host OS paths, file state & abort racing --------------------------------------------------------------------------

/** A register path on this machine. An environment value counts only when it is absolute. */
export function externalToolPath(target: ExternalToolPath, home: string, env: NodeJS.ProcessEnv): string {
  const override = target.env === undefined ? undefined : env[target.env];
  if (override && isAbsolute(override)) return resolve(override);
  const configHome = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? resolve(env.XDG_CONFIG_HOME) : join(home, ".config");
  return join(target.base === "home" ? home : configHome, ...target.segments);
}

function missingOrThrow(error: NodeJS.ErrnoException): null {
  if (error.code === "ENOENT") return null;
  throw error;
}

export function readTextOrNull(filePath: string): Promise<string | null> {
  return fs.readFile(filePath, "utf8").catch(missingOrThrow);
}

/** Inspect the named entry, including a dangling symbolic link. */
export function lstatOrNull(filePath: string): Promise<Stats | null> {
  return fs.lstat(filePath).catch(missingOrThrow);
}

/** Follow symbolic links to their targets. */
export function statOrNull(filePath: string): Promise<Stats | null> {
  return fs.stat(filePath).catch(missingOrThrow);
}

export async function exists(filePath: string): Promise<boolean> {
  return (await statOrNull(filePath)) !== null;
}

/** The pending call, or the signal's reason as soon as it is aborted. */
export function untilAborted<T>(pending: Promise<T>, signal: AbortSignal, fallbackReason?: () => unknown): Promise<T> {
  pending.catch(() => undefined);
  const reason = () => signal.reason ?? (fallbackReason ? fallbackReason() : signal.reason);
  if (signal.aborted) return Promise.reject(reason());
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(reason());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending, aborted]).finally(() => signal.removeEventListener("abort", onAbort));
}
