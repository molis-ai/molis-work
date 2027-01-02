import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
execFileSync(process.env.MOLIS_WORK_WORKER_BUILD || 'worker-build', ['--release', '--locked', '--no-opt', '--out-dir', 'dist'], {
  cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'inherit', env: process.env,
});
const dist = new URL('./dist/', import.meta.url);
const entry = new URL('index.js', dist);
renameSync(entry, new URL('rust-worker.js', dist));
writeFileSync(entry, "export {default, WorkSubscription, RealtimeAuthority, RealtimeRoom, TeamAIInvocation, AIBillingGuard} from '../src/realtime-worker.mjs';\n");
