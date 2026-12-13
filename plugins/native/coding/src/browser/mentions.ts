// The composer inserts a complete path, quoting names outside the plain @path grammar.
const mention = (path: string) => "@" + (/^[\p{L}\p{M}\p{N}_.\-/]*[\p{L}\p{M}\p{N}_-]$/u.test(path) ? path : JSON.stringify(path));

import type { WorkspaceSymbols } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { ComposerMention } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { matches } from "./matching.js";
import type { Translate } from "./types.js";
import { symbolMentionNames } from "../symbol-mention.js";

export interface MentionPorts {
  readonly translate: Translate;
  /** The directory the session's rounds run in; "" while none is chosen. */
  readonly workspace: () => string;
  readonly files: (workspaceId: string, signal: AbortSignal) => Promise<{ files: string[] }>;
  readonly symbols: (workspaceId: string, file: string, signal: AbortSignal) => Promise<WorkspaceSymbols>;
}

const LIMIT = 12;
const baseName = (path: string) => {
  const own = path.replace(/\/$/, "");
  return own.slice(own.lastIndexOf("/") + 1).toLowerCase();
};

/**
 * What `@` names in Coding's composer (unified-input-voice K4, the composer's `mentions`): a workspace file by `@path`, ranked by
 * its base name first, or one definition in it by `@path#name`. The list of files is read once per workspace and each file's
 * definitions once; a read that failed is tried again on the next look. The composer puts `@path` (or `@path#name`) in the text.
 */
export function codingMentions({ translate: readText, workspace, files, symbols }: MentionPorts) {
  const fileLists = new Map<string, Promise<string[]>>(), symbolLists = new Map<string, Promise<ReturnType<typeof symbolMentionNames>>>();
  const once = <Value>(cache: Map<string, Promise<Value>>, key: string, read: () => Promise<Value>) => {
    let found = cache.get(key);
    if (!found) {
      cache.set(key, found = read());
      found.catch(() => cache.delete(key));
    }
    return found;
  };
  return async (query: string, signal: AbortSignal): Promise<readonly ComposerMention[]> => {
    const at = workspace();
    if (!at) throw new Error(readText("coding.palette.choose-workspace"));
    // Chinese punctuation mode may type `＃` for `#`.
    const hash = query.search(/[#＃]/);
    if (hash > 0) {
      const file = query.slice(0, hash), word = query.slice(hash + 1).toLowerCase();
      const list = await once(symbolLists, JSON.stringify([at, file]), async () => {
        const read = await symbols(at, file, signal);
        if (read.outcome !== "symbols") throw new Error(readText(read.outcome === "no-service" ? "coding.palette.no-service"
          : read.outcome === "service-unavailable" ? "coding.palette.service-unavailable" : "coding.palette.unreadable"));
        return symbolMentionNames(read.symbols);
      });
      return list.filter(symbol => matches(word, symbol.name))
        .sort((a, b) => Number(!a.name.toLowerCase().startsWith(word)) - Number(!b.name.toLowerCase().startsWith(word)) || a.range.start.line - b.range.start.line)
        .map(symbol => ({ title: symbol.name, hint: readText("coding.palette.symbol-line", { line: symbol.range.start.line + 1 }), insert: mention(file) + "#" + symbol.token }));
    }
    const word = query.toLowerCase(), list = await once(fileLists, at, () => files(at, signal).then(value => value.files));
    return list.filter(path => matches(word, path))
      .sort((a, b) => Number(!baseName(a).startsWith(word)) - Number(!baseName(b).startsWith(word)) || a.length - b.length).slice(0, LIMIT)
      .map(path => {
        const slash = path.lastIndexOf("/");
        return { title: path.slice(slash + 1), ...(slash > 0 ? { hint: path.slice(0, slash) } : {}), insert: mention(path) };
      });
  };
}
