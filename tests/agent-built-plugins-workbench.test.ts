import assert from 'node:assert/strict';
import test from 'node:test';
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginRail } from '@molis-ai/molis-work-app-workbench';
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

test('a plugin installed from the studio is a tile that opens its own stage', () => {
  const packs = chinesePagePacks();
  const primitives = { readText: pageTextForPacks("zh", packs), escapeHtml, icon };
  const pluginId = '9de886d4-ee8b-4024-a599-9fbba135933d';
  const directory = [{ plugin_id: pluginId, name: '随手记 <b>',
    ui: { views: [{ view_id: 'app', slot: 'stage' as const, title: '随手记 <b>' }] } }];
  const draw = (enabled: readonly string[], entries = directory) => withPagePacks('zh', packs, () => renderPluginRail(primitives, enabled, entries));
  const rail = draw([pluginId]);
  assert.match(rail, new RegExp(`data-work-surface-open="${pluginId}"`), 'listed with the other project tools');
  assert.match(rail, /<span>随手记 &lt;b&gt;<\/span>/, 'a model-written name is text, never markup');
  assert.doesNotMatch(rail, new RegExp(`data-directory-open="${pluginId}"`), 'it has no directory panel to open');
  assert.doesNotMatch(draw([]), new RegExp(`data-work-surface-open="${pluginId}"`), 'an installation outside the project is not listed');
  assert.doesNotMatch(draw([], []), new RegExp(`data-work-surface-open="${pluginId}"`), 'nothing installed, nothing listed');
});
