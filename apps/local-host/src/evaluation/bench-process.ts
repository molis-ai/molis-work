/**
 * One question's own process (`bench.ts` starts it). A question runs a whole Host, and a Host keeps things by process as well as by Home, so this is
 * what keeps it apart from the person's: their Home, their environment and their secrets are not in here. The Home it works on and an environment
 * without the person's are given at the start; the question and the model come over IPC and stay in memory. When the Host goes away, so does it.
 */
import { realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { followSystemProxy } from "@molis-ai/molis-work-host-base/pinned-http";
import { EvaluationBenchFailure } from "@molis-ai/molis-work-service-evaluation";
import { releaseHeldHomeSqlite, sqliteErrorName } from "@molis-ai/molis-work-storage";
// This process does not load the Host's entry, so what the Host hands to the packages below it is handed over here.
import "../connector-host.js";
import "../model-host.js";
import { answerInRoom } from "./room.js";
import { OWN_PREFIX, ROOM_PREFIX, TEMPORARY_PREFIX, type BenchError, type BenchOrder, type BenchReply } from "./host.js";

// Inherited non-credential proxy env vars forwarded by `benchEnvironment()` apply to `fetch()` in this isolated child process.
followSystemProxy(process.env);
const home = process.env.MOLIS_WORK_HOME, own = process.env.HOME, leaving = new AbortController();

/**
 * When the process that started this one is gone, nothing else will delete the question's folders. Only the three it was given, and only when they
 * are where and what they were made as: side by side, under their own names.
 */
function leaveNothing(): void {
  const temporary = tmpdir();
  const made = (path: string | undefined, prefix: string): path is string => {
    if (path === undefined || !basename(path).startsWith(prefix)) return false;
    try { return realpathSync(dirname(path)) === realpathSync(dirname(temporary)); } catch { return false; }
  };
  if (!made(temporary, TEMPORARY_PREFIX)) return;
  if (made(home, ROOM_PREFIX)) { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
  if (made(own, OWN_PREFIX)) rmSync(own, { recursive: true, force: true });
  rmSync(temporary, { recursive: true, force: true });
}
/** What an error is, without its words. SQLite reports every failure under one code; its own name says whether the file was busy or damaged. */
const nameOf = (error: unknown): BenchError => {
  const code = sqliteErrorName(error) ?? (error as { code?: unknown } | null)?.code;
  return { name: error instanceof Error ? error.name : typeof error, ...(typeof code === "string" ? { code } : {}) };
};
let answering = false;
const leave = () => leaving.abort();
// Gone before it gave the question: there is nothing to finish, only the folders to delete.
process.once("disconnect", () => { if (answering) leave(); else { leaveNothing(); process.exit(0); } });
// More than one may come, from whoever started this and from the system: only the first says anything new, and none may end it before its folders are gone.
process.on("SIGTERM", leave);

process.once("message", (order: BenchOrder) => {
  answering = true;
  let unclosed: BenchReply["unclosed"];
  void (async (): Promise<BenchReply> => {
    if (!home) throw new Error("A question needs a Home of its own");
    return { t: "done", result: await answerInRoom(home, order.sample, order.model, leaving.signal, error => { unclosed = nameOf(error); }) };
  })().catch((error: unknown): BenchReply => ({ t: "failed", reason: error instanceof EvaluationBenchFailure ? error.reason : "failed", message: error instanceof Error ? error.message : String(error),
    error: nameOf(error) }))
    .then(answered => {
      const reply: BenchReply = unclosed ? { ...answered, unclosed } : answered;
      if (process.connected) return process.send!(reply, () => process.exit(0));
      leaveNothing();
      process.exit(0);
    });
});
