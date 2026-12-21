import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

test('the room protocol and runtime have no dependency on the document plugin or its editor', () => {
  const boundaries = [
    'packages/contracts/src/platform/realtime.ts', 'packages/contracts/src/platform/ui.ts',
    'packages/contracts/src/platform/plugin-core-specs.ts', 'packages/plugin-sdk/src/realtime-room.ts',
    'apps/workbench/src/browser/plugin-frame/streams.ts', 'apps/workbench/src/browser/plugin-frame/child.ts',
    'apps/local-host/src/plugin-stage-data-http.ts', 'apps/local-host/src/plugin-page-http.ts',
    'apps/local-host/src/plugin-page-authority.ts', 'apps/local-host/src/team-realtime-socket.ts',
    'apps/sync-worker/src/realtime-worker.mjs', 'server/src/realtime/room.mjs',
  ];
  const ownerCode = /94020ba8-1177-4976-a21a-f2ee58b702e2|PAGES_PLUGIN_ID|(?:molis-work-plugin-|native[\/])pages\b|["']pages\.|prosemirror|PagesBody|PagesRecord/i;
  for (const file of boundaries) assert.doesNotMatch(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), ownerCode, file);
});
