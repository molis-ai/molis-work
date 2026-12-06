/**
 * A plugin's own files in the Home: the root and top-level entries are what its Manifest declares (`owner_files`, PG-102), like any
 * plugin's; the Host gives the service to a definition on its start list, whose root its store registry holds as this plugin's
 * (the root may also be the directory of the plugin's own library; the library's files are not among the entries), and to an installed
 * code package, whose root is that installation's own folder: in a project, `<Home>/projects/<project>/plugin-files/<owner>/`; on the Home
 * Runtime, `<Home>/plugin-files/<owner>/` (S-64). The owner key is the plugin's UUID; the plugin names no folder.
 * A code package in the ExtensionHost gets the same client with no location: its `rootPath()` is refused (RAC-354).
 *
 * Inside the plugin's own action (or a background job that action started) the call needs the action to declare the file permission
 * and the caller to hold it. Outside every action and job (`start`, a route, a timer set up there) there is no caller to ask, and the
 * installation's current grants alone decide: `storage:private` and the file permission, so a plugin that is disabled, uninstalled or
 * revoked can neither read nor write.
 */
export type PluginOwnerFileInfo = { readonly kind: "file"; readonly byte_length: number } | { readonly kind: "directory" };
export interface PluginOwnerFileEntry { readonly name: string; readonly kind: "file" | "directory" }
export interface PluginOwnerFilesReader {
  stat(relative: string): PluginOwnerFileInfo | null;
  read(relative: string): Uint8Array | null;
  list(relative: string): readonly PluginOwnerFileEntry[];
}
export interface PluginOwnerFilesWriter extends PluginOwnerFilesReader {
  mkdir(relative: string): void;
  writeFile(relative: string, bytes: Uint8Array, mode: "create" | "replace"): void;
  replaceFileAtomic(relative: string, bytes: Uint8Array): void;
  copyFile(source: string, target: string): void;
  removeTree(relative: string): void;
  setAccess(relative: string, access: "readonly" | "readwrite"): void;
}
export interface PluginOwnerFilesClient extends PluginOwnerFilesReader {
  /** Location of this owner's declared root; grants no additional file access. */
  rootPath(): string;
  /** The callback may be async. Its writer expires when the callback returns, throws or settles; every writer call checks authority again. */
  write<Result>(run: (writer: PluginOwnerFilesWriter) => Result | PromiseLike<Result>): Promise<Result>;
}
export interface PluginOwnerFilesDeclaration {
  readonly entries: readonly PluginOwnerFileEntry[];
  readonly read_permission: string;
  readonly write_permission: string;
}
