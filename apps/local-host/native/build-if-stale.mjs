import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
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

/**
 * One of the Host's macOS helper applications, built by its own `build.sh` only when its sources are newer than the app: every rebuild
 * re-signs it, and an unchanged helper need not be touched. Off macOS there is none, but the release still declares its folder
 * (package.json `files`), so there it holds a note and the release installs; the Host finds no helper.
 */
export function buildHelper(here, { out, app, executable, sources, what }) {
  const folder = path.join(here, out);
  if (process.platform === 'darwin') {
    buildIfStale(path.join(here, 'build.sh'), path.join(folder, app, 'Contents', 'MacOS', executable),
      [...sources.map(name => path.join(here, name)), path.resolve(here, '../sign-helper.sh'), path.resolve(here, '../../../../package.json')]);
    return;
  }
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'README.md'), `The ${what} is built on macOS only; this build ran on ${process.platform}.\n`);
}
