import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIfStale } from '../build-if-stale.mjs';

// Builds the computer helper with local-host on macOS (specs/computer-use D10), only when its sources are newer than the
// app: every rebuild re-signs it, and an unchanged helper need not be touched.
if (import.meta.main) {
  if (process.platform === 'darwin') {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const executable = path.join(here, 'bin', 'Molis Work Computer Helper.app', 'Contents', 'MacOS', 'computer-helper');
    buildIfStale(path.join(here, 'build.sh'), executable, [path.join(here, 'Sources'), path.resolve(here, '../../../../package.json')]);
  } else {
    // The helper is a macOS app. The release still declares its folder (package.json `files`), so elsewhere it holds this note and
    // the release installs; the Host finds no helper off macOS (src/computer/computer-surfaces.ts).
    const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'README.md'), `The computer helper is built on macOS only; this build ran on ${process.platform}.\n`);
  }
}
