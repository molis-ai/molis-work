import { workspaceFileSubjectId, WORKSPACE_FILE_SUBJECT_KIND, type WorkspaceDocumentSymbol, type WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { ComposerMention, ComposerMentionPick } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { matches } from "./dom.js";
import type { Translate } from "./dom.js";

/** One entry of the workspace's index (`coding.files`): a file or a folder, by its path in the workspace. */
export interface WorkspaceEntry { readonly path: string; readonly kind: "file" | "folder" }

export interface MentionPorts {
  readonly translate: Translate;
  /** The directory the session's rounds run in; "" while none is chosen. */
  readonly workspace: () => string;
  readonly files: (workspaceId: string, signal: AbortSignal) => Promise<{ entries: readonly WorkspaceEntry[] }>;
  readonly symbols: (workspaceId: string, file: string, signal: AbortSignal) => Promise<WorkspaceSymbols>;
  /** A file or folder as it is now, by its exact reference (`coding.pick`): what a chosen row puts on the strip. */
  readonly pick: (workspaceId: string, entry: WorkspaceEntry, signal: AbortSignal) => Promise<{ ref: MaterialRef }>;
}

const LIMIT = 12;
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

/**
 * What `@` names in Coding's composer (unified-input-voice K4, the composer's `mentions`): a workspace file or folder, ranked by its
 * base name first, or one definition in a file, found by typing `path#name`. That split only narrows the menu: nothing typed is kept
 * or sent. The list of files is read once per workspace and each file's definitions once, until a round ends (`forget`); a read that failed
 * is tried again on the next look. Choosing a row takes its exact reference (`take`): a file or folder pinned to what it is now, read through the session; a
 * definition pinned to the file revision its definitions were read at, with the whole lines it spans and its name. The person's text
 * gets the row's plain label (`src/a.ts`, `src/lib/`, `currentStreak`), sent exactly as written and never read back.
 */
export function codingMentions({ translate: readText, workspace, files, symbols, pick }: MentionPorts) {
  type Definitions = { fingerprint: string; symbols: readonly WorkspaceDocumentSymbol[] };
  interface Entry<Value> { promise: Promise<Value>; controller: AbortController; waiters: number; settled: boolean }
  const fileLists = new Map<string, Entry<readonly WorkspaceEntry[]>>(), symbolLists = new Map<string, Entry<Definitions>>();
  const abortError = () => {
    const error = new Error("Aborted");
    error.name = "AbortError";
    return error;
  };
  const once = <Value>(cache: Map<string, Entry<Value>>, key: string, signal: AbortSignal, read: (shared: AbortSignal) => Promise<Value>): Promise<Value> => {
    if (signal.aborted) return Promise.reject(abortError());
    let entry = cache.get(key);
    if (!entry) {
      const controller = new AbortController();
      const created: Entry<Value> = { promise: null as unknown as Promise<Value>, controller, waiters: 0, settled: false };
      created.promise = read(controller.signal).then(
        value => { created.settled = true; return value; },
        error => { created.settled = true; if (cache.get(key) === created) cache.delete(key); throw error; },
      );
      cache.set(key, created);
      entry = created;
    }
    if (entry.settled) return entry.promise;
    const active = entry;
    active.waiters += 1;
    return new Promise<Value>((resolve, reject) => {
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", onAbort);
        active.waiters -= 1;
      };
      const onAbort = () => {
        release();
        if (active.waiters === 0 && !active.settled) {
          if (cache.get(key) === active) cache.delete(key);
          active.controller.abort();
        }
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      active.promise.then(
        value => { if (done) return; release(); resolve(value); },
        error => { if (done) return; release(); reject(error); },
      );
    });
  };
  const mentions = async (query: string, signal: AbortSignal): Promise<readonly ComposerMention[]> => {
    const at = workspace();
    if (!at) throw new Error(readText("coding.palette.choose-workspace"));
    // Chinese punctuation mode may type `＃` for `#`.
    const hash = query.search(/[#＃]/);
    if (hash > 0) {
      const file = query.slice(0, hash), word = query.slice(hash + 1).toLowerCase();
      const list = await once(symbolLists, JSON.stringify([at, file]), signal, async shared => {
        const read = await symbols(at, file, shared);
        if (read.outcome !== "symbols") throw new Error(readText(read.outcome === "no-service" ? "coding.palette.no-service"
          : read.outcome === "service-unavailable" ? "coding.palette.service-unavailable" : "coding.palette.unreadable"));
        return { fingerprint: read.fingerprint, symbols: read.symbols };
      });
      const subject = { kind: WORKSPACE_FILE_SUBJECT_KIND, id: workspaceFileSubjectId(at, file.split("/")) };
      return list.symbols.filter(symbol => matches(word, symbol.name))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(word)) - Number(!b.name.toLowerCase().startsWith(word)) || a.range.start.line - b.range.start.line)
        .map(symbol => {
          const { start, end } = symbol.range, line = start.line + 1;
          // The definition in the revision its file's definitions were read at, as whole lines: the round finds it again by its name there.
          const chosen: ComposerMentionPick = { ref: { subject, pin: { mode: "current", read_revision: list.fingerprint }, range: { anchor: symbol.name, line, length: end.line - start.line + 1 } },
            title: symbol.name, label: symbol.name, hint: `${file}:${line}` };
          return { title: symbol.name, hint: readText("coding.palette.symbol-line", { line }), take: async () => chosen };
        });
    }
    const word = query.toLowerCase(), list = await once(fileLists, at, signal, shared => files(at, shared).then(value => value.entries));
    return list.filter(entry => matches(word, entry.path))
      .sort((a, b) => Number(!baseName(a.path).startsWith(word)) - Number(!baseName(b.path).startsWith(word)) || a.path.length - b.path.length).slice(0, LIMIT)
      .map(entry => {
        const slash = entry.path.lastIndexOf("/"), label = entry.kind === "folder" ? `${entry.path}/` : entry.path;
        return { title: entry.path.slice(slash + 1) + (entry.kind === "folder" ? "/" : ""), ...(slash > 0 ? { hint: entry.path.slice(0, slash) } : {}),
          take: async (taking: AbortSignal): Promise<ComposerMentionPick> => ({ ref: (await pick(at, entry, taking)).ref, title: label, label }) };
      });
  };
  /** The files may have changed (a round ended): the next look reads the lists again. A read still under way keeps its readers. */
  return Object.assign(mentions, { forget: () => { fileLists.clear(); symbolLists.clear(); } });
}
