// What a judgment use says of itself: a person reads its name, when it is asked and what the answer does in their own language; a model reads English.
import assert from "node:assert/strict";
import test from "node:test";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { HOST_SURFACE_REGISTRATIONS, PREINSTALLED_LIST, liveHostJudgmentRuleAuthoringCatalog, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import type { JudgmentRuleAuthoringCatalog, JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import { FUNCTIONS_PROVIDER_ID, functionContextActions } from "@molis-ai/molis-work-module-judgment-rules";
import type { ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { openTestHome } from "./fixtures/test-home.js";

const LOCALES = ["en", "zh", "ja"] as const;
const HAN = /\p{Script=Han}/u;
const manifests = new Map([...PREINSTALLED_LIST, ...HOST_SURFACE_REGISTRATIONS].map(({ manifest }) => [manifest.plugin_uuid, manifest]));

/** The word as the owner's own dictionary has it in exactly this language, with no fallback to another. */
function ownWord(provider: ActionProvider, ref: TextRef | undefined, locale: string, at: string): string {
  assert.ok(ref && "key" in ref && ref.key, `${at} has its words in its owner's dictionary`);
  const manifest = provider.kind === "system" ? undefined : manifests.get(provider.plugin_id!);
  const word = (provider.kind === "system" ? workbenchPlatformText : manifest && pluginPackageText(manifest))?.pack(locale)?.messages[ref.key];
  assert.ok(typeof word === "string" && word.trim(), `${at} has no word in ${locale}`);
  return word;
}

test("every registered judgment use has its words in each language, the judgment rule settings show them, and models read English", { timeout: 180_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Uses", [...BUILTIN_PLUGIN_IDS]);
  const person = await home.host.localPersonContext(project.reference), client = home.host.actionClient(project.reference);
  const views = await client.discover(person), registered = home.host.judgmentUses(project.reference);
  const uses = registered.flatMap(({ provider, uses: declared }) => declared.map(use => ({ provider, use })));
  for (const use_id of ["home.dock", "feed.capture", "inbox.next"]) assert.ok(uses.some(({ use }) => use.use_id === use_id), `${use_id} is registered`);

  const forModel = runWithLocale("zh", () => liveHostJudgmentRuleAuthoringCatalog(views, registered, home.home, false));
  const settings = new Map<string, JudgmentRuleAuthoringCatalog>();
  for (const locale of LOCALES) {
    // What the settings page of this project asks for.
    const response = await fetch(`${home.origin}/projects/${project.project_id}/api/functions/catalog`, { headers: { "accept-language": locale } });
    assert.equal(response.status, 200);
    settings.set(locale, (await response.json() as { catalog: JudgmentRuleAuthoringCatalog }).catalog);
  }
  for (const { when, configure_at, effect } of forModel.destinations) assert.doesNotMatch([when, configure_at, effect].join(" "), HAN, "a model reads the platform's own sentences in English");
  for (const { provider, use } of uses) {
    const of = (catalog: JudgmentRuleAuthoringCatalog) => {
      const row = catalog.destinations.find(item => item.destination_id === use.use_id && item.provider_id === provider.provider_id);
      assert.ok(row, `${use.use_id} is offered where rules are written`);
      const options = catalog.options.filter(item => item.destination_id === use.use_id && item.provider_id === provider.provider_id && use.options);
      return { words: [row.title, row.when, row.effect], options: options.map(({ title, hint }) => [title, hint]) };
    };
    const english = [use.title, use.trigger, use.description, ...(use.options ?? []).map(option => option.title)];
    for (const text of english) assert.doesNotMatch(text, HAN, `${use.use_id}: what a model reads is English`);
    assert.deepEqual(of(forModel), { words: english.slice(0, 3), options: (use.options ?? []).map(({ title }) => [title, use.description]) });
    for (const locale of LOCALES) {
      const word = (field: string, ref: TextRef | undefined) => ownWord(provider, ref, locale, `${use.use_id} ${field}`);
      const description = word("description_text", use.description_text);
      assert.deepEqual(of(settings.get(locale)!), {
        words: [word("title_text", use.title_text), word("trigger_text", use.trigger_text), description],
        options: (use.options ?? []).map(option => [word(option.key, option.title_text), description]),
      }, `${use.use_id} in ${locale}`);
    }
  }

  // P1-20: agent.mcp destination title and mcp_invoke object kind localize for people (never bare "Agent") while models read English.
  const modelAgent = forModel.destinations.find(item => item.destination_id === "agent.mcp");
  assert.equal(modelAgent?.title, "Agent");
  for (const locale of LOCALES) {
    const catalog = settings.get(locale)!;
    const dest = catalog.destinations.find(item => item.destination_id === "agent.mcp");
    assert.equal(dest?.title, workbenchPlatformText.pack(locale)!.messages["workbench.judgment-rules-client.agent-mcp"], `agent.mcp title in ${locale}`);
    const kind = catalog.subjects.find(item => item.subject_kind === "mcp_invoke");
    assert.equal(kind?.title, workbenchPlatformText.pack(locale)!.messages["workbench.object-kind.agent"], `mcp_invoke kind in ${locale}`);
    assert.notEqual(dest?.title, "Agent", `person never sees raw "Agent" destination title in ${locale}`);
    assert.notEqual(kind?.title, "Agent", `person never sees raw "Agent" object kind in ${locale}`);
    // P2-11: explicit locale parameter overrides ambient locale and localizes agent action & provider titles,
    // both directly and through the live functionContextActions.catalog action handler.
    const ambient = locale === "en" ? "zh" : "en";
    const explicit = runWithLocale(ambient, () => liveHostJudgmentRuleAuthoringCatalog(views, registered, home.home, true, locale));
    const viaAction = (await runWithLocale(ambient, () =>
      client.invoke({ ...person, locale }, { capability_id: functionContextActions.catalog.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {}),
    ) as { catalog: JudgmentRuleAuthoringCatalog }).catalog;
    for (const resolved of [explicit, viaAction]) {
      assert.equal(resolved.destinations.find(item => item.destination_id === "agent.mcp")?.title, dest?.title, `explicit locale ${locale} destination title`);
      assert.equal(resolved.subjects.find(item => item.subject_kind === "mcp_invoke")?.title, kind?.title, `explicit locale ${locale} mcp_invoke kind`);
      for (const row of resolved.destinations) {
        if (row.provider_id === "system.home") {
          assert.equal(row.plugin_title, workbenchPlatformText.pack(locale)!.messages["workbench.provider.home"], `home provider title in ${locale}`);
        }
      }
    }
  }
});

test("the places a rule can be used name the use in the person's language, and in English to a model", { timeout: 180_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Places", [...BUILTIN_PLUGIN_IDS]);
  const person = await home.host.localPersonContext(project.reference), registered = home.host.judgmentUses(project.reference);
  const rule = (await home.host.actionClient(project.reference).discover(person)).find(view => view.action.kind === "judgment");
  assert.ok(rule, "the shipped rules are registered");
  const reference = { capability_id: rule.capability_id, provider_id: rule.provider.provider_id };
  for (const locale of LOCALES) {
    // P2-11: caller.locale must be honored even when ambient locale differs.
    const ambient = locale === "en" ? "zh" : "en";
    const places: JudgmentRulePlace[] = await runWithLocale(ambient, () => home.host.judgments(project.reference).places({ ...person, locale }, registered, reference));
    for (const { provider, uses: [use] } of registered.filter(row => row.uses.some(({ use_id }) => use_id === "home.dock" || use_id === "inbox.next"))) {
      const place = places.find(row => row.use_id === use!.use_id), title = ownWord(provider, use!.title_text, locale, use!.use_id);
      assert.deepEqual([place?.use_title, place?.title], [title, title], `${use!.use_id} in ${locale}`);
    }
    const homePlace = places.find(row => row.use_id === "home.dock");
    assert.equal(homePlace?.provider_title, workbenchPlatformText.pack(locale)!.messages["workbench.provider.home"], `home.dock provider_title in ${locale}`);
  }
  // Every reader of these words divides callers alike: a workflow reads the language under way, an external client English.
  for (const [audience, locale] of [["workflow", "zh"], ["mcp", "en"]] as const) {
    const caller = { ...person, audience, locale: "zh" };
    const [places, catalog] = await runWithLocale("zh", async () => [
      await home.host.judgments(project.reference).places(caller, registered, reference),
      (await home.host.actionClient(project.reference).invoke(caller, { capability_id: functionContextActions.catalog.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {}) as { catalog: JudgmentRuleAuthoringCatalog }).catalog,
    ] as const);
    assert.ok(places.length, `${audience} sees places`);
    for (const place of places) {
      const { provider, uses: declared } = registered.find(row => row.provider.provider_id === place.provider_id)!, use = declared.find(({ use_id }) => use_id === place.use_id)!;
      const title = audience === "mcp" ? use.title : ownWord(provider, use.title_text, locale, use.use_id);
      assert.equal(place.use_title, title, `${use.use_id} to ${audience}`);
      const listed = catalog.destinations.find(row => row.destination_id === use.use_id && row.provider_id === place.provider_id);
      assert.equal(listed?.title, title, `${use.use_id} in the catalog to ${audience}`);
    }
  }
});
