import assert from "node:assert/strict";
import test from "node:test";
import { publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { feedManifest, feedQueryActions, feedRuleActions, feedSourceActions } from "@molis-ai/molis-work-plugin-feed";
import { pageText } from "./fixtures/page-text.js";
import { publishingProject } from "./fixtures/published-object.js";

test("publishing Feed sources and rules never starts a pull or matches an unrelated project source", async t => {
  const { personal, project, publish, me } = await publishingProject(t, feedManifest);
  const input = { kind: "configured" as const, integration_id: "custom-rss", values: { feed_url: "https://example.com/updates.xml" }, name: "Launches" };
  const { source } = await personal.invoke(feedSourceActions.register, input);
  const repeated = await personal.invoke(feedSourceActions.register, { ...input, values: { feed_url: "https://Example.com/updates.xml#news" } });
  assert.equal(repeated.source.source_id, source.source_id);
  const secondHome = await publishingProject(t, feedManifest);
  const separate = await secondHome.personal.invoke(feedSourceActions.register, input);
  assert.notEqual(separate.source.source_id, source.source_id, "independent subscriptions have independent identities");
  const { rule } = await personal.invoke(feedRuleActions.create, { name: "Releases", match: { source_id: source.source_id } });
  const published = await publish("feed_rule", rule.rule_id);
  const open = () => me.invoke(publishingActions.open, published.here);
  const words = pageText("zh", "feed");
  assert.equal(published.file.data, [rule.name, words("feed.ui.suggest-manual-review")].join("\n"));
  const query = "新品\r\n  market reports";
  const search = (await personal.invoke(feedSourceActions.register, { kind: "web_query", query, name: "Web updates" })).source;
  const shared = await publish("source", search.source_id);
  assert.equal(shared.file.data, [search.name, search.description, words("feed.sources.web-search"), query].join("\n"));
  assert.equal((await project.invoke(feedQueryActions.snapshot, {})).sources.some(row => row.source_id === search.source_id), false);
  assert.deepEqual((await open()).related, [null]);
  assert.ok(!JSON.stringify(await open()).includes(source.source_id));
  // Even the same plugin may not pass off the rule's UUID as a subscription.
  await assert.rejects(project.invoke(feedManifest.actions!.find(action => action.capability_id === "feed.source.continue")!, { artifact: {
    version_uuid: published.version_uuid, artifact_type_id: "feed.source", availability: "available",
    content_kind: "reference", content_ref: published.version_uuid,
  } }), { code: "actions.input_invalid" });
  const subscription = await publish("source", source.source_id);
  assert.equal((await open()).related?.[0]?.reference_id, subscription.here.reference_id);
  const source_id = await subscription.save();
  const snapshot = await project.invoke(feedQueryActions.snapshot, {});
  const copy = snapshot.sources.find(s => s.source_id === source_id)!;
  assert.equal(copy.status, "paused");
  assert.equal(copy.enabled, false);
  assert.equal((copy.config.values as Record<string, string>).feed_url, "https://example.com/updates.xml");
  assert.equal(copy.credential_ref, null);
  assert.equal(copy.last_sync_at, null);
  assert.equal((await project.invoke(feedSourceActions.register, input)).source.source_id, source_id);
  await project.invoke(feedSourceActions.update, { source_id, name: "Team" });
  assert.equal((await personal.invoke(feedQueryActions.snapshot, {})).sources.find(s => s.source_id === source.source_id)?.name, "Launches");

  await assert.rejects(project.invoke(feedRuleActions.create, { name: "Empty", match: {}, enabled: false }), { code: "feed.out_rule_invalid" });
  const rule_id = await published.save();
  const saved = (await project.invoke(feedRuleActions.list, {})).items.find(r => r.rule_id === rule_id)!;
  assert.equal(saved.enabled, false);
  assert.equal(saved.judgment, null);
  assert.deepEqual(saved.match, {});
  await assert.rejects(project.invoke(feedRuleActions.update, { rule_id, patch: { enabled: true } }), { code: "feed.out_rule_invalid" });
  const updated = await project.invoke(feedRuleActions.update, { rule_id, patch: { enabled: true, match: { source_id } } });
  assert.equal(updated.rule.match.source_id, source_id);
  assert.equal(updated.rule.enabled, true);
});
