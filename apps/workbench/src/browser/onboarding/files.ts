import type { FileMetadata, SourceKind } from "./types.js";

// IndexedDB keeps the File's bytes but does not reliably clone webkitRelativePath.
export type UploadFile = { path: string; file: File };
export const pickedFile = (file: File): UploadFile => ({ path: file.webkitRelativePath || file.name, file });

export type Scan = {
  kind: SourceKind;
  list: UploadFile[];
  chosen: UploadFile[];
  index: number;
  bytes: number;
  reasons: NonNullable<FileMetadata["skipped_reasons"]>;
  rules: string[];
  baseEntries: number;
  dupEntries: number;
};
export type Grant = { id: SourceKind; path?: string; state: string };
interface DirectoryCommands {
  context_directory_status: Grant[];
  context_directory_authorize: Grant;
  context_directory_forget: Grant;
  context_directory_preview: FileMetadata;
  context_directory_stage: { path: string; staged?: string; reason?: string };
}
type ScanEvent = { id: string; visited: number; kept: number; bytes: number };
type Desktop = {
  core: { invoke<K extends keyof DirectoryCommands>(command: K, args?: Record<string, unknown>): Promise<DirectoryCommands[K]> };
  event?: { listen(name: string, receive: (event: { payload: ScanEvent }) => void): Promise<unknown> };
};
export const desktop = (globalThis as typeof globalThis & { __TAURI__?: Desktop }).__TAURI__;
export const native = Boolean(desktop?.core?.invoke);
export const invoke = <K extends keyof DirectoryCommands>(command: K, args?: Record<string, unknown>) => desktop!.core.invoke(command, args);

export const uploadsByPath = (files: readonly UploadFile[]) => {
  const taken = new Map<string, File>();
  for (const { path: name, file } of files) {
    let path = name;
    for (let n = 2; taken.has(path); n++) path = "(" + n + ")/" + name;
    taken.set(path, file);
  }
  return taken;
};
