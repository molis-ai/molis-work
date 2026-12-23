import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { resolveSyncEndpoint } from "@molis-ai/molis-work-module-sync-replication";
import { workSettings } from "../../scripts/account-environments.mjs";

const configured = workSettings("dev", undefined, { publicOnly: true }).syncOrigin;
const url = new URL(resolveSyncEndpoint({ local: true, origin: configured || process.env.MOLIS_WORK_SYNC_ORIGIN || undefined }));
// URL.port is empty at protocol defaults. Wrangler needs the actual listener port.
const port = url.port || (url.protocol === "https:" ? "443" : "80");
const cli = fileURLToPath(new URL("./node_modules/wrangler/bin/wrangler.js", import.meta.url));
const worker = spawn(process.execPath, [cli, "dev", "--config", "wrangler.jsonc", "--local", "--ip", url.hostname, "--port", port, ...process.argv.slice(2)], {
  cwd: new URL("../../apps/sync-worker/", import.meta.url), stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => worker.kill(signal));
const [code] = await once(worker, "exit");
process.exitCode = code ?? 1;
