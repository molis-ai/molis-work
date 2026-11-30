import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIfStale } from '../build-if-stale.mjs';

if (process.platform === 'darwin') {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Helpers retired in batch 112 (renamed to molis-material; transcription removed). A checkout built before then still has them in bin/.
  for (const retired of ['jelly-material', 'jelly-whisper']) rmSync(path.join(here, 'bin', retired), { force: true });
  buildIfStale(path.join(here, 'build.sh'), path.join(here, 'bin', 'molis-material'), [path.join(here, 'MolisMaterial.swift')]);
} else {
  // The helper is a macOS program. The release still declares its folder (package.json `files`), so elsewhere it holds this
  // note and the release installs; the Host reports the helper unavailable off macOS (src/material-native.ts).
  const bin = fileURLToPath(new URL('bin/', import.meta.url));
  mkdirSync(bin, { recursive: true });
  writeFileSync(new URL('bin/README.md', import.meta.url), `The material helper is built on macOS only; this build ran on ${process.platform}.\n`);
}
