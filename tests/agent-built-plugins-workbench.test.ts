import assert from 'node:assert/strict';
import test from 'node:test';
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginRail } from '../apps/workbench/src/immersive-shell.ts';
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

test('a plugin installed from the studio is a rail entry under 更多 that opens its own stage', () => {
  const packs = chinesePagePacks();
  const primitives = { readText: pageTextForPacks("zh", packs), escapeHtml, icon };
  // A plugin is on the rail when the project selects its UUID, as the partition's membership does once it is installed there.
  const html = withPagePacks("zh", packs, () => renderPluginRail(primitives, ['9de886d4-ee8b-4024-a599-9fbba135933d'],
    [{ id: 'app-9de886d4-ee8b-4024-a599-9fbba135933d', plugin_id: '9de886d4-ee8b-4024-a599-9fbba135933d', name: '随手记 <b>', chosen: false,
      ui: { views: [{ view_id: 'app', slot: 'stage' as const, title: '随手记 <b>' }] } }]));
  const more = html.slice(html.indexOf('>更多<'), html.indexOf('>拓展<'));
  assert.match(more, /data-work-surface-open="app-9de886d4-ee8b-4024-a599-9fbba135933d"/, 'listed with the other project tools');
  assert.match(more, /<span>随手记 &lt;b&gt;<\/span>/, 'a model-written name is text, never markup');
  assert.doesNotMatch(more, /data-directory-open="app-/, 'it has no directory panel to open');
  assert.doesNotMatch(withPagePacks("zh", packs, () => renderPluginRail(primitives, [])), /data-work-surface-open="app-/, 'nothing installed, nothing listed');
});
