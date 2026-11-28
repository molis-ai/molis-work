import { isAbsolute, relative, resolve } from "node:path";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginFolderBusyNotice } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * Folders a plugin's approved operation is changing right now (batch 109-2, design §2(b) B4): an executing review of a kind that declares
 * `writes_workspace`, and the folders it asked to be left alone (`quiet_directories`, a `source_run`'s place). Process-local and kept
 * nowhere: a hold ends with its execution. Other writers (a work terminal, a Characters run, the Agent) read it when they start writing in
 * a folder and show the person the platform's own sentence, naming the plugin by its own `name_text`; platform code never names a plugin.
 */
interface Hold { readonly directories: readonly string[]; readonly plugin_text: OwnedTextRef }
const holds = new Map<string, Set<Hold>>();

/** The platform's sentence; `{plugin}` is the owner plugin's own name, filled when it is shown. */
export const FOLDER_BUSY_TEXT: OwnedTextRef = Object.freeze({ owner: "workbench", key: "workbench.folder-busy.notice" });

const within = (inner: string, outer: string) => {
  const path = relative(outer, inner);
  return path === "" || !path.startsWith("..") && !isAbsolute(path);
};

/** Marks the folders busy for `home` until the returned release is called (an execution's `finally`). */
export function holdFolders(home: string, input: { readonly directories: readonly string[]; readonly plugin_text: OwnedTextRef }): () => void {
  const key = resolve(home), hold: Hold = Object.freeze({ directories: Object.freeze(input.directories.map(directory => resolve(directory))), plugin_text: input.plugin_text });
  let set = holds.get(key);
  if (!set) holds.set(key, set = new Set());
  set.add(hold);
  return () => {
    const current = holds.get(key);
    current?.delete(hold);
    if (current?.size === 0) holds.delete(key);
  };
}

/**
 * `execute` with the operation's folders held while it runs, when its kind declares `writes_workspace`: for the Host's own interim
 * entries that ask the reviewed-operation port directly (the service holds its own, `plugin-reviews-service.ts`).
 */
export function holdingWhile<A extends unknown[], T>(home: string, operation: { readonly writes_workspace: boolean; readonly directory: string; readonly quiet_directories?: readonly string[]; readonly plugin_text: OwnedTextRef },
  execute: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  return async (...args) => {
    const release = operation.writes_workspace ? holdFolders(home, { directories: [operation.directory, ...operation.quiet_directories ?? []], plugin_text: operation.plugin_text }) : () => {};
    try { return await execute(...args); } finally { release(); }
  };
}

/** The notice for a writer about to write in `directory`: busy when a held folder holds it or lies inside it. Null when nothing holds it. */
export function folderBusyNotice(home: string, directory: string): PluginFolderBusyNotice | null {
  const target = resolve(directory);
  for (const hold of holds.get(resolve(home)) ?? []) {
    if (hold.directories.some(held => within(target, held) || within(held, target))) return { text: FOLDER_BUSY_TEXT, plugin_text: hold.plugin_text };
  }
  return null;
}

/** The notice in the current language: the platform's sentence with the plugin's own name in it. */
export function folderBusyWords(notice: PluginFolderBusyNotice): string {
  const name = say.text(notice.plugin_text);
  if ("literal" in notice.text) return notice.text.literal;
  return say.text({ ...notice.text, args: [{ name: "plugin", kind: "text", text: name }] });
}
