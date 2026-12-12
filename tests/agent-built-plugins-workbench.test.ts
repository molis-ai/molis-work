import assert from 'node:assert/strict';
import test from 'node:test';
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderPluginRail } from '@molis-ai/molis-work-app-workbench';
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

test('a plugin installed from the studio is a rail entry under 更多 that opens its own stage', () => {
  const packs = chinesePagePacks();
  const primitives = { readText: pageTextForPacks("zh", packs), escapeHtml, icon };
  const pluginId = '9de886d4-ee8b-4024-a599-9fbba135933d';
  const directory = [{ plugin_id: pluginId, name: '随手记 <b>', chosen: false,
    ui: { views: [{ view_id: 'app', slot: 'stage' as const, title: '随手记 <b>' }] } }];
  const draw = (enabled: readonly string[], entries = directory) => withPagePacks('zh', packs, () => renderPluginRail(primitives, enabled, entries));
  const more = /<p class="plugin-rail-subgroup" data-rail-zone="more">更多<\/p>([\s\S]+?)<button[^>]*data-rail-tools-toggle/u.exec(draw([pluginId]))?.[1];
  assert.ok(more, 'the installed plugin is grouped under 更多');
  assert.match(more, new RegExp(`data-work-surface-open="${pluginId}"`), 'listed with the other project tools');
  assert.match(more, /<span>随手记 &lt;b&gt;<\/span>/, 'a model-written name is text, never markup');
  assert.doesNotMatch(more, new RegExp(`data-directory-open="${pluginId}"`), 'it has no directory panel to open');
  assert.doesNotMatch(draw([]), new RegExp(`data-work-surface-open="${pluginId}"`), 'an installation outside the project is not listed');
  assert.doesNotMatch(draw([], []), new RegExp(`data-work-surface-open="${pluginId}"`), 'nothing installed, nothing listed');
});
