import { cliEntryProbe, REACHED_THE_PLATFORM } from "./cli-entry-probe.ts";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createHomeSnapshot, createMolisWorkLocalHost, runV1Cli } from "@molis-ai/molis-work-app-local-host/testing";
import { acquireStorageOwner } from "@molis-ai/molis-work-storage";
import { openMemoryLedger } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";

/** The parent releases this exact production boundary by writing one byte, never by a timer. */
function barrier(phase: string, gate: string): void {
  process.send?.({ phase });
  const descriptor = fs.openSync(gate, "r");
  try {
    if (fs.readSync(descriptor, Buffer.alloc(1), 0, 1, null) !== 1) throw new Error("entry barrier lost its parent");
  } finally { fs.closeSync(descriptor); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, home, target, gate] = process.argv.slice(2);
  if (!home || !target || !gate) throw new Error("entry fixture requires Home, target and gate");
  if (mode === "snapshot") {
    const original = fs.copyFileSync;
    let paused = false;
    fs.copyFileSync = function (...args: unknown[]): void {
      if (!paused) { paused = true; barrier("snapshot-payload", gate); }
      Reflect.apply(original, fs, args);
    };
    syncBuiltinESMExports();
    try { await createHomeSnapshot({ homeDirectory: home, destination: target }); }
    finally { fs.copyFileSync = original; syncBuiltinESMExports(); process.disconnect(); }
  } else if (mode === "cli") {
    const host = createMolisWorkLocalHost({ homeDirectory: home, onRuntimeOpen: () => barrier("cli-runtime", gate) });
    try {
      // The library at `target` exists (the test made it); the command opens it and reaches the platform, which finds nothing to review.
      await runV1Cli(cliEntryProbe(target, "entry-window"), { homeDirectory: home, localHost: host })
        .catch((error: { code?: string }) => { if (error.code !== REACHED_THE_PLATFORM.code) throw error; });
    } finally { await host.close(); process.disconnect(); }
  } else if (mode === "ledger") {
    const owner = acquireStorageOwner(join(home, "agent-runtime")), ledger = openMemoryLedger({ homeDirectory: home });
    try {
      ledger.transaction(() => ledger.saveTask("tidy", LOCAL_PERSON_ACTOR_ID, "purge-preview-business-change", { value: "committed after preview" }, new Date().toISOString()));
      barrier("ledger-commit", gate);
    } finally { ledger.close(); owner.release(); process.disconnect(); }
  } else throw new Error("unknown entry window");
}
