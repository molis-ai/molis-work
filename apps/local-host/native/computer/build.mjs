import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHelper } from '../build-if-stale.mjs';

// Builds the computer helper with local-host on macOS (specs/computer-use D10); see `buildHelper`.
if (import.meta.main) buildHelper(path.dirname(fileURLToPath(import.meta.url)), { out: 'bin', app: 'Molis Work Computer Helper.app', executable: 'computer-helper', sources: ['Sources', 'plist-strings.mjs'], what: 'computer helper' });
