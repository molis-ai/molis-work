import { pageByKey } from "@molis-ai/molis-work-plugin-sdk";
import { constants as bufferConstants } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { PluginDirectoryEntry, PluginDirectoryReadRequest, PluginDirectoryReadResult } from "@molis-ai/molis-work-contracts/platform/plugin-directory";


const DEFAULT_TEXT_BYTES = 2_000_000;
const DEFAULT_BYTES = 8_000_000;

/** Bounded filesystem reads. The owner rechecks its captured invocation after each asynchronous operation. */
export async function readGrantedDirectory(root: string, request: PluginDirectoryReadRequest, check: () => void, reader: string): Promise<PluginDirectoryReadResult> {
      const segments = request.path ?? [];
      if (!Array.isArray(segments) || segments.some(segment => typeof segment !== "string" || !segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\"))) {
        return { outcome: "denied" };
      }
      let current = root;
      try {
        for (const segment of segments) {
          check();
          const next = join(current, segment);
          const info = await lstat(next); check();
          if (info.isSymbolicLink()) return { outcome: "denied" };
          const actual = await realpath(next); check();
          const rel = relative(root, actual);
          if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return { outcome: "denied" };
          current = actual;
        }
        const kind = request.kind ?? "directory";
        if (kind === "directory") {
          const info = await lstat(current); check();
          if (!info.isDirectory() || info.isSymbolicLink()) return { outcome: "unsupported" };
          const dirents = await readdir(current, { withFileTypes: true }); check();
          const page = pageByKey(dirents, request, 100, dirent => dirent.name, reader, ["directory", root, current]);
          const entries: PluginDirectoryEntry[] = [];
          for (const dirent of page.items) {
            check();
            const path = [...segments, dirent.name];
            if (dirent.isSymbolicLink()) { entries.push({ name: dirent.name, path, kind: "other" }); continue; }
            const child = join(current, dirent.name);
            const childInfo = await lstat(child); check();
            entries.push({ name: dirent.name, path, kind: dirent.isDirectory() ? "directory" : dirent.isFile() ? "file" : "other", ...(dirent.isFile() ? { size: childInfo.size } : {}) });
          }
          return { outcome: "directory", items: entries, next_cursor: page.next_cursor };
        }
        const info = await lstat(current); check();
        if (!info.isFile() || info.isSymbolicLink()) return { outcome: "unsupported" };
        const requested = request.max_bytes ?? (kind === "text" ? DEFAULT_TEXT_BYTES : DEFAULT_BYTES);
        if (!Number.isSafeInteger(requested) || requested <= 0) return { outcome: "denied" };
        const representable = kind === "text" ? bufferConstants.MAX_STRING_LENGTH : Math.floor(bufferConstants.MAX_STRING_LENGTH / 4) * 3;
        const limit = Math.min(requested, bufferConstants.MAX_LENGTH, representable);
        if (info.size > limit) return { outcome: "too-large", bytes: info.size, limit };
        const handle = await open(current, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const opened = await handle.stat(); check();
          if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) return { outcome: "changed" };
          if (opened.size > limit) return { outcome: "too-large", bytes: opened.size, limit };
          const bytes = Buffer.alloc(opened.size);
          let offset = 0;
          while (offset < bytes.length) {
            check();
            const read = await handle.read(bytes, offset, bytes.length - offset, offset); check();
            if (!read.bytesRead) break;
            offset += read.bytesRead;
          }
          if (offset !== bytes.length) return { outcome: "changed" };
          return kind === "text" ? { outcome: "text", text: bytes.toString("utf8"), bytes: bytes.length } : { outcome: "bytes", data: bytes.toString("base64"), bytes: bytes.length };
        } finally { await handle.close(); }
      } catch (error) {
        check();
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { outcome: "missing" };
        return { outcome: "denied" };
      }
}
