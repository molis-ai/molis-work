import type { Dirent } from "node:fs";
import type { HomeStoreRegistry, StorageOwner } from "@molis-ai/molis-work-storage";

/** What the launcher check is asked about: one Runtime's connection to one Home, during one confirmed plan. */
export interface LauncherValidationContext {
  runtime_id: string;
  launcher_path: string;
  home_directory: string;
  plan_id: string;
  onProtocolError?(step: "initialize" | "tools/list", code: number): void;
  onStderr?(output: string): void;
}

/** A Runtime's connection credential, one entry of the Home's secret store. */
export interface ClientCredentials {
  storePath(home: string): string;
  held(home: string, clientId: string): boolean;
  /** Issues or removes it; `rollback` puts back what was there and says whether it could. */
  change(home: string, clientId: string, action: "connect" | "remove", assertCurrent: () => void): { rollback(): boolean };
}

/** The running Host a person uninstalls from: its own storage ownership is used, and its close waits for the uninstall to settle. */
export interface RunningHost {
  running(): boolean;
  ownHome(home: string): StorageOwner;
  retain(settled: () => Promise<void>): () => void;
}

/**
 * What installing, connecting, running and removing Molis Work needs of the Host. The Host hands it over once, where it makes its installer
 * (`apps/local-host/src/host-installer.ts`), and the services reach the Host in no other way.
 */
export interface InstallerHost {
  /** An explicit Home, otherwise the one this process serves, as its real path (S-11). */
  resolveHome(homeDirectory?: string): string;
  /** A sentence of the command line's, or the key itself when no command line is running. */
  commandText(key: string): string;
  /** Writes a new Home's memory preferences, only while it holds nothing but the installer's own directories; says whether it did. */
  prepareMemory(home: string, ownsInstallDirectories: (entries: readonly Dirent[]) => boolean): boolean;
  /** Every store of a Home, which a purge covers. */
  stores(home: string): HomeStoreRegistry;
  /** The Agent runtime's directory, whose one owner process holds the Home's storage. */
  agentRuntimeDirectory(home: string): string;
  acquireHome(home: string): StorageOwner;
  controlTokenPath(home: string): string;
  /** Whether the Home's web entry answers and proves it is this Home's, and the expected process when one is named. */
  webHealthy(home: string, expectedProcessId?: number): Promise<boolean>;
  /** Whether every port the web entry may take is taken. */
  webPortsBusy(): Promise<boolean>;
  /** Those ports, as a person reads them in a message. */
  readonly webPortSpan: string;
  readonly clientCredentials: ClientCredentials;
  /** Starts the installed launcher and checks it answers a Runtime's first requests. */
  validateLauncher(context: LauncherValidationContext): Promise<boolean>;
  /** The account environment a release profile ships with. */
  accountEnvironmentOf(profile: string): string;
}
