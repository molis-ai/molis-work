import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { molisWorkHostProjectReference } from '@molis-ai/molis-work-app-local-host/testing';
import { feedQueryActions, feedSourceActions } from '@molis-ai/molis-work-plugin-feed';
import { inboxActions } from '@molis-ai/molis-work-plugin-inbox';
import { openGoalBrowser } from './fixtures/goal-browser.js';
import { pluginFrameBrowser } from './fixtures/plugin-frame-browser.js';
import { scriptRssNetwork } from './fixtures/source-network.js';
import { typedActionClient } from './fixtures/typed-actions.js';

const live = process.env.MOLIS_WORK_LIVE_ACCEPTANCE === '1';
test('Live public RSS uses production fetch, deduplicates, and opens retained content', {skip:!live,timeout:120000}, async t => {
  await readSubscription(t, 'https://simonwillison.net/atom/everything/');
});

test('Feed opens the retained article past the preview in the project that subscribed', {timeout:120000}, async t => {
  const url = 'https://example.com/news.xml';
  const body = 'Research notes. '.repeat(140) + 'End of the retained article.';
  scriptRssNetwork(t, new Map([[url, `<rss version="2.0"><channel><title>Notes</title><link>https://example.com/</link>
    <item><title>Research</title><link>https://example.com/article</link><description>${body}</description></item></channel></rss>`]]), []);
  await readSubscription(t, url, body);
});

async function readSubscription(t: TestContext, feed_url: string, expected?: string) {
  const b = await openGoalBrowser(t, true, undefined, null);
  if (!b) return;
  assert.ok(b.localHost && b.projectId);
  const ref = molisWorkHostProjectReference({ databasePath: b.databasePath, projectId: b.projectId });
  const owner = await b.localHost.localPersonContext(ref);
  const client = typedActionClient(b.localHost.actionClient(ref));
  const { source } = await client.invoke(owner, feedSourceActions.register, {
    kind: 'configured', integration_id: 'custom-rss', name: '公开 RSS 验收', values: { feed_url },
  });
  const sync = async () => {
    const result = await client.invoke({ ...owner, signal: AbortSignal.timeout(45000) }, feedSourceActions.sync, { source_id: source.source_id });
    const { outcome, receipt } = result.run;
    if (outcome === 'partial') {
      assert.equal(receipt?.requirement_met, true);
      assert.ok(Array.isArray(receipt.warnings) && receipt.warnings.includes('provider_limit_applied'));
    } else assert.equal(outcome, 'completed', JSON.stringify(result.run));
    return result;
  };
  const first = await sync();
  assert.ok(first.created > 0, 'actual remote entries persisted');
  const second = await sync();
  assert.equal(second.created, 0, 'unchanged remote entries are not duplicated');

  const feed = builtinPluginUuid('feed');
  const view = await pluginFrameBrowser(t, b, feed);
  await b.navigate(() => b.command('Page.navigate', { url: `${b.origin}/projects/${b.projectId}/?openPlugin=${feed}` }, b.sessionId));
  const row = `[data-feed-entry-source-id="${source.source_id}"]`;
  await view.waitFor(`document.querySelector('${row}')`);
  const itemId = await view.evaluate<string>(`document.querySelector('${row}').dataset.feedItemId`);
  await view.click(`[data-feed-entry-id="${itemId}"]`);
  const detail = `[data-feed-detail="${itemId}"]`;
  await view.waitFor(`document.querySelector('${detail}[data-feed-detail-read="read"] [data-feed-action=inbox]')`);
  const { item } = await client.invoke(owner, feedQueryActions.item, { item_id: itemId });
  assert.ok(item.read_at);
  const content = item.materials[0]?.content;
  assert.ok(content);
  if (expected) {
    assert.equal(content, expected);
    assert.ok(await view.evaluate<boolean>(`document.querySelector('${detail} .feed-rich-content').textContent.includes(${JSON.stringify(expected)})`));
  }
  await view.click(`${detail} [data-feed-action=inbox]`);
  await view.waitFor(`document.querySelector('${detail} [data-destination-state="inbox"]')`);
  const inbox = await client.invoke(owner, inboxActions.list, {});
  assert.ok(inbox.items.some(entry => entry.subject_type === 'feed_item' && entry.subject_id === item.item_id), 'Inbox retains the actual Feed reference');
  t.diagnostic(JSON.stringify({ firstCreated: first.created, secondCreated: second.created, retainedBodyCharacters: content.length, inbox: true }));
}
