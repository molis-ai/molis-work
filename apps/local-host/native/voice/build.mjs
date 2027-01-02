import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHelper } from '../build-if-stale.mjs';

// Builds the voice helper with local-host on macOS (120-2); see `buildHelper`.
if (import.meta.main) buildHelper(path.dirname(fileURLToPath(import.meta.url)), { out: 'dist', app: 'Molis Work Voice Helper.app', executable: 'voice-helper', sources: ['Sources', 'voice.entitlements', 'plist-strings.mjs'], what: 'voice helper' });
