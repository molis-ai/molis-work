// What a search source calls its object kinds: a person reads each in their own language, a model reads English, and a kind nobody named is not offered.
import assert from "node:assert/strict";
import test from "node:test";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { HOST_SURFACE_REGISTRATIONS, PREINSTALLED_LIST, liveHostJudgmentRuleAuthoringCatalog, pluginPackageText, projectReferenceKinds } from "@molis-ai/molis-work-app-local-host/testing";
import { inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { defineSearchEntriesAction, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleAuthoringCatalog } from "@molis-ai/molis-work-contracts/modules/functions";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { workflowsActions } from "@molis-ai/molis-work-plugin-workflows";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openTestHome } from "./fixtures/test-home.js";

const LOCALES = ["en", "zh", "ja"] as const;
const HAN = /\p{Script=Han}/u;
const manifests = new Map([...PREINSTALLED_LIST, ...HOST_SURFACE_REGISTRATIONS].map(({ manifest }) => [manifest.plugin_uuid, manifest]));

/** The word as the owner's own dictionary has it in exactly this language, with no fallback to another. */
function ownWord(view: ActionView, key: string, locale: string): unknown {
  const manifest = view.provider.kind === "system" ? undefined : manifests.get(view.provider.plugin_id!);
  const reader = view.provider.kind === "system" ? workbenchPlatformText : manifest && pluginPackageText(manifest);
  return reader?.pack(locale)?.messages[key];
}

test("every registered object kind has a name in each language, the judgment rule settings and Workflows show it, and models read English", { timeout: 180_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Kinds", [...BUILTIN_PLUGIN_IDS]);
  const person = await home.host.localPersonContext(project.reference), client = home.host.actionClient(project.reference);
  const views = await client.discover(person);
  const registered = views.flatMap(view => (view.action.search_source?.kinds ?? []).map(entry => ({ view, entry })));
  assert.ok(registered.length > 20, `the shipped sources are registered: ${registered.length}`);
  const words = new Map<string, Record<string, string>>();
  for (const { view, entry } of registered) {
    const at = `${view.capability_id} ${entry.kind}`, ref = entry.title_text;
    assert.ok(ref && "key" in ref && ref.key, `${at} names its kind in its own dictionary`);
    assert.doesNotMatch(entry.title, HAN, `${at}: the title a model reads is English`);
    const said = Object.fromEntries(LOCALES.map(locale => [locale, ownWord(view, ref.key!, locale)]));
    for (const locale of LOCALES) assert.ok(typeof said[locale] === "string" && said[locale], `${at} has no name in ${locale}`);
    assert.equal(said.en, entry.title, `${at}: a person and a model read the same English name`);
    words.set(entry.kind, said as Record<string, string>);
  }
  for (const { title } of projectReferenceKinds(views, undefined)) assert.doesNotMatch(title, HAN);

  const uses = home.host.judgmentUses(project.reference);
  const forModel = runWithLocale("zh", () => liveHostJudgmentRuleAuthoringCatalog(views, uses, home.home, false));
  for (const { title } of forModel.subjects) assert.doesNotMatch(title, HAN, "a model reads the catalog's kinds in English");
  for (const locale of LOCALES) {
    const { subjects } = runWithLocale(locale, () => liveHostJudgmentRuleAuthoringCatalog(views, uses, home.home));
    for (const { subject_kind, title } of subjects.slice(2)) assert.equal(title, words.get(subject_kind)?.[locale], `${subject_kind} in ${locale}`);
    assert.ok(subjects.some(({ subject_kind }) => subject_kind === "form"));
    // The Home's settings page reads the same names, though the Home lists no project plugin's source.
    const { catalog } = await (await fetch(`${home.origin}/api/functions/catalog`, { headers: { "accept-language": locale } })).json() as { catalog: JudgmentRuleAuthoringCatalog };
    const shown = new Map(catalog.subjects.map(({ subject_kind, title }) => [subject_kind, title]));
    assert.equal(shown.get("feed_item"), words.get("feed_item")![locale]);
    assert.equal(shown.get("home_event"), workbenchPlatformText.pack(locale)!.messages["workbench.capabilities.home-item"]);
    for (const [kind, title] of shown) assert.notEqual(title, kind, `${kind} is shown by its id`);

    const { objects } = await client.invoke({ ...person, locale }, { capability_id: workflowsActions.abilities.capability_id, provider_id: builtinPluginUuid("workflows") }, {}) as { objects: { kinds: { kind: string; title: string }[] }[] };
    const picked = objects.flatMap(source => source.kinds);
    assert.ok(picked.length > 10);
    for (const { kind, title } of picked) assert.equal(title, words.get(kind)![locale], `Workflows: ${kind} in ${locale}`);
  }
});

test("a kind no search source names is left out of the judgment rule settings", () => {
  const source = defineSearchEntriesAction("fixture.search.entries", [{ kind: "fixture_note", title: "Fixture note", surface: "fixture" }], "fixture notes", []);
  const provider = { provider_id: "fixture", kind: "plugin", title: "Fixture" } as const, availability = { available: true } as const;
  const views: ActionView[] = [{ ...source, provider, availability }, { ...source, capability_id: "fixture.run", provider, availability, action: { ...source.action, search_source: undefined, subject_kinds: ["fixture_run"] } }];
  assert.deepEqual(liveHostJudgmentRuleAuthoringCatalog(views).subjects.slice(2), [{ subject_kind: "fixture_note", title: "Fixture note" }]);
});

test("a kind's name takes no arguments or fallback", () => {
  const problems = (title_text: object) => inspectActionDeclarations([defineSearchEntriesAction("fixture.search.entries",
    [{ kind: "fixture_note", title: "Fixture note", title_text: title_text as { key: string }, surface: "fixture" }], "fixture notes", [])], undefined);
  assert.deepEqual(problems({ key: "fixture.note" }), []);
  for (const wrong of [{ key: "fixture.note", args: { name: "x" } }, { key: "fixture.note", fallback: "Note" }, { key: 1 }, { literal: " " }])
    assert.match(problems(wrong).join("\n"), /search source kind fixture_note title_text must be a single-line text reference/);
});
