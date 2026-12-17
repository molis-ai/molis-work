import { watch } from "node:fs";
import { afterTransaction, onVersionStoreWrite } from "@molis-ai/molis-work-module-artifacts";
import type { PluginInputGraph } from "@molis-ai/molis-work-plugin-runtime";
import type { LocalSqliteJournal } from "@molis-ai/molis-work-storage";

/** Re-read the committed journal after a local write or a filesystem notification from another writer. */
export function observePluginArtifacts(projectId: string, journal: LocalSqliteJournal, wiring: PluginInputGraph): () => void {
  let cursor = -1, stopped = false, queued = false;
  const suspend = () => {
    cursor = -1;
    wiring.suspend("Artifact journal unreadable, input delivery suspended");
  };
  const refresh = () => {
    queued = false;
    if (stopped) return;
    if (!journal.db.open) { stop(); return; }
    try {
      // Ports carry process items and selected 成果; a committed change to either can change an input.
      const current = Math.max(journal.eventCursor(projectId, "artifact"), journal.eventCursor(projectId, "process_item"));
      if (current === cursor) return;
      wiring.evaluateAll();
      cursor = current;
    } catch { suspend(); }
  };
  // Never notify a consumer from a transaction whose outer owner can still roll back: wait until this connection has none.
  const schedule = () => { if (!queued && !stopped) { queued = true; afterTransaction(journal.db, refresh); } };
  const file = journal.db.name;
  // R8, SQLite format: a file-backed project keeps its WAL open for the life of this connection.
  // A read opens the WAL before subscribing. Watch the file itself so unrelated directory traffic never wakes the Host.
  let watcher: ReturnType<typeof watch> | undefined;
  if (file && file !== ":memory:") {
    const wal = journal.db.pragma("journal_mode", { simple: true }) === "wal";
    journal.eventCursor(projectId);
    watcher = watch(wal ? file + "-wal" : file, { persistent: false }, schedule);
    watcher.on("error", suspend);
  }
  const unlisten = onVersionStoreWrite(journal.db, schedule);
  const stop = () => { stopped = true; unlisten(); watcher?.close(); };
  schedule();
  return stop;
}
