import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

function latestMtime(entries) {
  let latest = 0;
  for (const entry of entries) {
    if (!existsSync(entry)) {
      continue;
    }
    const stat = statSync(entry);
    latest = Math.max(latest, stat.mtimeMs);
    if (stat.isDirectory()) {
      for (const child of readdirSync(entry)) {
        latest = Math.max(latest, latestMtime([path.join(entry, child)]));
      }
    }
  }
  return latest;
}

export function buildIfStale(script, output, sources) {
  const built = existsSync(output) ? statSync(output).mtimeMs : 0;
  if (built && latestMtime([script, ...sources]) <= built) return;
  const result = spawnSync('bash', [script], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
