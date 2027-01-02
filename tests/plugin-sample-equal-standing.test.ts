import type { PresentationBlockSeries } from "@molis-ai/molis-work-contracts/platform/presentation";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type SurfaceBlockOffer, type SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { HOST_PLUGIN_IDS, artifactProducerSources, onboardingTakers, pluginInstallActions, withFunctionsService, type LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { MolisWorkServer } from "../apps/desktop/launchers/mcp/server.js";
import { pluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { ONBOARDING_DOCUMENTS_INPUT_SCHEMA, ONBOARDING_DOCUMENTS_RESULT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { defineSettingsActions, defineSubjectOffersAction, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { HOME_DOCK_USE_ID, SYSTEM_HOME_DOCK_FUNCTION_KEY, type JudgmentRecord, type JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { INBOX_DISMISS_OPTION_ID, INBOX_DONE_OPTION_ID } from "@molis-ai/molis-work-plugin-inbox";
import { judgmentRecommendationKeys, subjectOfferChoiceKey } from "@molis-ai/molis-work-kernel";
import {
  bindActionClient, defineArtifactPreviewAction, defineJudgmentSlotActions, defineWorkflowContentActions, defineSubjectContextAction, definePlacementRelationAction, defineSearchEntriesAction, defineResumeSummaryAction,
  actionInputSubject, actionResultSubject, intakeMaterial, isPlacementRelationPart, isResumeSummaryAction,
  ActionError, LOCAL_PERSON_ACTOR_ID, PLACEMENT_RELATION_ROLES, type ActionView, type JudgmentUse,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginInvalidateTarget, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { functionContextActions, ruleFunctionReference } from "@molis-ai/molis-work-module-judgment-rules";
import { searchActions, type SearchQueryResponse } from "@molis-ai/molis-work-contracts/services/search";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { wordDocument } from "./fixtures/office-files.js";
import { sandboxTimeout, person as sandboxPerson, ref } from "./fixtures/home-sandbox.js";
import { NOTES_CLIENT, PACKAGE_ACTIONS, PACKAGE_CODE, packageAuthor, packageMethod, codeBundle, withStage, type PackageFiles } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { settingsEditor } from "./fixtures/plugin-settings-frame.js";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { exerciseReview } from "./fixtures/signed-tool-review.js";
import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { openTestHome } from "./fixtures/test-home.js";
import { projectInstallation } from "./fixtures/installed-package-host.js";

// PEQ-05 (specs/plugin-equal-standing/contract-design.md §5): the repository's third-party sample uses only contracts and the plugin SDK, and
// declares what the built-in plugins declare. The Host offers each to the person as it offers a built-in one, and MCP reads its resume summary.

const SAMPLE = new URL("../examples/plugin-sample/", import.meta.url);
const PLUGIN = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";
/** The sample's action ids are its own words (`com.example.notes.*`); its identity is the UUID. */
const id = (name: string) => "com.example.notes." + name;

/** The sample as the loader hands it to the Host: its code with its one prompt body (`readPackagedPrompts`). */
const loadSample = async (): Promise<PluginDefinition> => ({ ...(await import(new URL("index.mjs", SAMPLE).href)).default,
  prompt_bodies: { "notes-helper": readFileSync(new URL("prompts/notes-helper.md", SAMPLE), "utf8") } });

function settingsInstallation(html: string) {
  const { plugin_install_id, manifest_digest, installation_generation, scope } = settingsEditor(html).identity;
  return { plugin_install_id, manifest_digest, installation_generation, scope };
}

async function settingsFrame(t: Parameters<typeof pluginFrameBrowser>[0], browser: ChromeHarness, page: Awaited<ReturnType<ChromeHarness["page"]>>) {
  const driver = { sessionId: page.sessionId, command: browser.command.bind(browser),
    on: browser.on.bind(browser), evaluate: <T = unknown>(expression: string) => page.evaluate<T>(expression) };
  return pluginFrameBrowser(t, driver, undefined, undefined, "[data-settings-surface] iframe[data-plugin-frame]");
}

test("PEQ-05: the sample depends only on the plugin SDK, and its Manifest passes the SDK's checks with every declaration", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", SAMPLE), "utf8")) as Record<string, Record<string, string> | undefined>;
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), ["@molis-ai/molis-work-plugin-sdk"], "what an outside author installs: the SDK, which brings the contracts");
  for (const field of ["devDependencies", "peerDependencies", "optionalDependencies"]) assert.equal(pkg[field], undefined, field);
  const manifest = parsePluginManifest(JSON.parse(readFileSync(new URL("manifest.json", SAMPLE), "utf8")));
  const action = (name: string) => manifest.actions!.find(item => item.capability_id === id(name))!.action;
  assert.ok(manifest.settings_entries?.entries.some(entry => entry.key === "greeting"), "a settings section");
  assert.ok(isResumeSummaryAction(action("resume.summary")), "a resume summary");
  assert.equal(action("notes.clear").requires_trusted_decision, true, "a write the person confirms in the platform's decision");
  assert.deepEqual(action("attach.list").placement_relation, { relation: "note", role: "list", target: { kind: "sample_note", noun: "Sample note", noun_text: { key: "notes.attach.noun" } } },
    "「挂到…」 not only for Goals");
  const note = { kind: "sample_note", id: "note-7" };
  assert.equal(actionResultSubject(action("helper.run"), { request_id: "ask" }, { id: "work-7" }), null, "starting work has not made a note");
  assert.deepEqual(actionInputSubject(action("notes.remind"), { subject_id: note.id }), note);
  assert.deepEqual(actionResultSubject(action("notes.write"), {}, { note: { id: note.id } })?.subject, note);
  const blank = action("notes.create").intake;
  assert.ok(blank && "start" in blank && blank.start && blank.accepts?.length === 0, "a blank starting point");
});

test("a settings refusal uses only the actual plugin's words or the shared words for its code", { timeout: 60_000 }, async t => {
  const sample = await loadSample();
  const own = "notes.error.result-missing";
  const diagnostic = "Only the project layer is kept";
  let key: string | undefined;
  let rejectReads = false;
  const definition: PluginDefinition = { ...sample, async start(context) {
    const contribution = await sample.start(context);
    return { ...contribution, actions: contribution.actions?.map(action => {
      if (action.capability_id !== id("settings.write") && action.capability_id !== id("settings.read")) return action;
      return { ...action, handle(...args: Parameters<typeof action.handle>) {
        if (!rejectReads && action.capability_id === id("settings.read")) return action.handle(...args);
        throw new ActionError("notes.setting_invalid", diagnostic, { text_key: "",
          kind: "invalid", details: { layer: "project" }, ...(key ? { text_key: key } : {}),
        });
      } };
    }) };
  } };
  const fixture = { definition, localePacks: () => pluginLocaleReader(sample.manifest, path => readFileSync(new URL(path, SAMPLE), "utf8")) };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
  const project = await f.project("Settings words");
  const path = `/settings/${PLUGIN}?project=${project.project_id}`;
  const page = await f.request(path);
  const installation = settingsInstallation(await page.text());
  rejectReads = true;
  for (const locale of ["zh", "en", "ja"]) {
    const words = (path: URL) => JSON.parse(readFileSync(path, "utf8")).messages as Record<string, string>;
    const specific = words(new URL(`locales/${locale}.json`, SAMPLE))[own];
    const shared = words(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url))["common.error.invalid"];
    assert.ok(specific && shared && specific !== shared);
    for (key of [own, "workbench.mainline.error.item-missing", undefined]) {
      const headers = { cookie: `molis_work_locale=${locale}` };
      const write = await f.request("/api/settings/plugin-entries/write", { method: "POST", headers,
        body: { ...installation, plugin_id: PLUGIN, project_id: project.project_id, key: "greeting", layer: "project", change: { set: "Hi" },
          expected_revision: "0", request_id: `${locale}-${key}` } });
      const read = await f.request(path, { headers });
      for (const response of [write, read]) {
        const body = await response.json() as { code: string; error: string; text_key?: string; call_id: string; diagnostic_id?: string; details: unknown };
        assert.deepEqual([response.status, body.code, body.details], [400, "notes.setting_invalid", { layer: "project" }]);
        assert.ok(body.call_id);
        if (response === read) assert.ok(body.diagnostic_id);
        else assert.equal(f.host.callLog!.find(body.call_id).find(row => row.capability_id === id("settings.write"))?.message, diagnostic);
        // Decision 97: a body names the key whose words it shows; a key the plugin may not name gave way to its kind's shared one, and a
        // plugin's JavaScript that named none still reads in the shared words for its kind.
        assert.equal(body.text_key, key === own ? own : key === undefined ? undefined : "common.error.invalid");
        assert.equal(body.error, key === own ? specific : shared, `${locale} ${key}`);
      }
    }
  }
  rejectReads = false;
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1280, 900);
    const frame = await settingsFrame(t, browser, page);
    await page.command("Page.navigate", { url: f.origin + "/settings/" + PLUGIN + "?project=" + project.project_id });
    await frame.waitFor("document.querySelector('[data-plugin-setting-editor] [type=submit]')");
    await frame.click("[data-plugin-setting-editor] [type=submit]");
    const output = "document.querySelector('[data-plugin-setting-editor] output')";
    await frame.waitFor(output + "?.querySelector('button[data-molis-call-id]')");
    const callId = await frame.evaluate(output + ".querySelector('button').getAttribute('data-molis-call-id')");
    assert.ok(typeof callId === "string" && callId);
    assert.equal(f.host.callLog!.find(callId).find(row => row.capability_id === id("settings.write"))?.message, diagnostic);
    const expected = await page.evaluate<string>("globalThis.t.text('common.error.invalid')");
    assert.ok((await frame.evaluate<string>(output + ".innerText")).includes(expected));
  } finally { await browser.close(); }
});

test("104-2 SEC an unkeyed plugin refusal reads in its kind's shared words, never the platform's sentence for its code, on settings writes, pages and stage reads", { timeout: 60_000 }, async t => {
  const sample = await loadSample();
  const contribution_id = PLUGIN + ".notes";
  const manifest: PluginManifest = { ...sample.manifest, ui: { ...sample.manifest.ui,
    contributions: [...sample.manifest.ui.contributions, contribution_id],
    views: [{ view_id: "notes", slot: "stage", title: "Notes", stage_data: { action: id("health") } }],
    page_routes: [{ route_id: "notes", path: "/sample-notes" }],
  } };
  let code = "actions.plugin_disabled";
  const definition: PluginDefinition = { ...sample, manifest, async start(context) {
    const contribution = await sample.start(context);
    return { ...contribution, views: [{ descriptor: { contribution_id, kind: "primary-page", label: "Notes", slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] } }],
      actions: contribution.actions?.map(action => [id("settings.write"), id("health")].includes(action.capability_id)
        ? { ...action, handle() { throw new ActionError(code, "The sample provider rejected this operation", { text_key: "" }); } } : action) };
  } };
  const fixture = { definition, localePacks: () => pluginLocaleReader(manifest, path => readFileSync(new URL(path, SAMPLE), "utf8")) };
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [fixture] } });
  const { project_id } = await f.project("Code-specific words");
  const installation = settingsInstallation(await (await f.request(`/settings/${PLUGIN}?project=${project_id}`)).text());
  for (const locale of ["en", "zh", "ja"]) {
    const { messages } = JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"));
    const headers = { cookie: `molis_work_locale=${locale}` };
    // The platform's sentence for a code ("this plugin is turned off", "connect the service") is the Host's to say: a plugin's own refusal
    // with that code keeps the code and its step, and reads as its kind.
    for (const [refusal, status, key, platformKey] of [["actions.plugin_disabled", 403, "common.error.forbidden", "common.error.plugin-disabled"],
      ["actions.connection_required", 503, "common.error.unavailable", "common.error.connection-required"]] as const) {
      code = refusal;
      assert.ok(messages[key] && messages[platformKey] && messages[key] !== messages[platformKey]);
      const check = async (response: Response) => {
        const body = await response.json();
        assert.deepEqual([response.status, body.code, body.error], [status, code, messages[key]], response.url);
        assert.equal(body.diagnostic_id, undefined, "the route handled the refusal before the server's unexpected-error handler");
      };
      await check(await f.request("/api/settings/plugin-entries/write", { method: "POST", headers,
        body: { ...installation, plugin_id: PLUGIN, project_id, key: "greeting", layer: "project", change: { set: "Hi" },
          expected_revision: "0", request_id: `${locale}-${code}` } }));
      for (const path of ["/sample-notes", "/api/stage/" + PLUGIN]) await check(await f.request(`/projects/${project_id}${path}`, { headers }));
    }
  }
});

test("sample note links retry only the same creation and never claim a detached link", { timeout: 60_000 }, async t => {
  const definition = await loadSample();
  const sample = { definition, localePacks: () => pluginLocaleReader(definition.manifest, path => readFileSync(new URL(path, SAMPLE), "utf8")) };
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [sample] } } });
  const project = await home.createProject("Sample standing");
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["storage:private", "materials:read"] };
  const views = await home.host.inspectActions(person, project.reference);
  const own = views.filter(view => view.provider.plugin_id === PLUGIN && view.availability.available);
  const view = (name: string) => own.find(item => item.capability_id === id(name))!;
  const call = async <O>(name: string, input: unknown) => await home.host.actionClient(project.reference).invoke(person, { capability_id: view(name).capability_id, provider_id: view(name).provider.provider_id }, input) as O;

  const subject = { kind: "page", id: "doc:1" }, other = { kind: "page", id: "doc" };
  const request = { subject, name: "Notes", request_id: "saved:1" };
  const create = (input: unknown) => call<{ targets: { kind: string; id: string }[] }>("attach.create", input);
  const first = await create(request), target = first.targets[0]!;
  assert.equal(first.targets.length, 1);
  assert.deepEqual(await call("attach.list", { subject }), first);
  const revision = async () => (await call<{ revision: string }>("notes.read", { subject_id: target.id })).revision;
  const before = await revision();
  assert.deepEqual(await create(request), first);
  const changed = { code: "notes.attachment_changed", text_key: "notes.error.attachment-changed" };
  await assert.rejects(create({ ...request, subject: other }), changed);
  await assert.rejects(create({ ...request, name: "Other name" }), changed);
  assert.deepEqual(await call("attach.list", { subject: other }), { targets: [] });
  assert.equal(await revision(), before, "replaying a request did not invalidate an open review");
  for (const action of ["attach.release", "attach.bind"]) {
    await assert.rejects(call(action, { subject, target: { ...target, kind: "page" } }), { code: "notes.not_found" });
  }
  assert.deepEqual(await call("attach.list", { subject }), first);
  await call("attach.release", { subject, target });
  await assert.rejects(create(request), changed);
  assert.deepEqual(await call("attach.list", { subject }), { targets: [] });

  const one = await create({ subject, name: "Notes" });
  const two = await create({ subject: other, name: "1:Notes" });
  assert.notEqual(one.targets[0]?.id, two.targets[0]?.id, "colons in names and ids do not join unrelated requests");
  assert.deepEqual(await call("attach.list", { subject: other }), two);
  assert.deepEqual(await call("attach.list", { subject }), one);
});

test("PEQ-05: in a project the sample's declarations are the person's to use, and MCP reads its resume summary like any plugin's", { timeout: 60_000 }, async t => {
  const original = await loadSample();
  const removed: { kind: string; id: string }[] = [];
  const definition: PluginDefinition = { ...original, async start(context) {
    const services = context.services!;
    const ui = Object.create(services.ui, { invalidate: { value(target?: PluginInvalidateTarget) {
      if (target?.objects === "gone") removed.push(...target.subjects ?? []);
      services.ui.invalidate(target);
    } } });
    return original.start({ ...context, services: Object.create(services, { ui: { value: ui } }) });
  } };
  const words = pluginLocaleReader(definition.manifest, path => readFileSync(new URL(path, SAMPLE), "utf8"));
  const sample = { definition, localePacks: () => words };
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [sample] } } });
  const project = await home.createProject("Sample standing", [builtinPluginUuid("dataset"), builtinPluginUuid("images")]);
  const person = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["storage:private", "materials:read"] };
  const views = await home.host.inspectActions(person, project.reference);
  const own = views.filter(view => view.provider.plugin_id === PLUGIN && view.availability.available);
  const view = (name: string) => own.find(item => item.capability_id === id(name))!;
  const call = async <O>(name: string, input: unknown) => await home.host.actionClient(project.reference).invoke(person, { capability_id: view(name).capability_id, provider_id: view(name).provider.provider_id }, input) as O;

  // Workbench: what the person can start from nothing, and where 「挂到…」 can hang a thing, come from the sample's own declarations.
  const starts = own.filter(item => { const intake = item.action.intake; return intake && "start" in intake && intake.start && intakeMaterial(intake, "text") === undefined; });
  assert.deepEqual(starts.map(item => item.capability_id), [id("notes.create")]);
  for (const role of PLACEMENT_RELATION_ROLES) {
    assert.ok(own.some(item => item.action.placement_relation?.relation === "note" && item.action.placement_relation.role === role && isPlacementRelationPart(item.action, role)), role);
  }
  const made = await call<{ note: { id: string } }>("notes.create", {});
  const doc = { kind: "page", id: "doc-1" }, note = { kind: "sample_note", id: made.note.id };
  // P1-4: notes.read returns a dotted open.surface without failing SUBJECT_CONTEXT_OUTPUT_SCHEMA validation.
  const noteContext = await call<{ subject: { kind: string; id: string }; open?: { surface: string; id: string } }>("notes.read", { subject_id: made.note.id });
  assert.deepEqual(noteContext.subject, note);
  assert.deepEqual(noteContext.open, { surface: PLUGIN, id: made.note.id });
  await assert.rejects(call("notes.read", { subject_id: "missing" }), { code: "notes.not_found", text_key: "notes.error.note-missing" });
  const bound = await call("attach.bind", { subject: doc, target: note, read: { title: "A document" } });
  assert.deepEqual(bound, { targets: [note] });
  assert.deepEqual(await call("attach.list", { subject: doc }), { targets: [note] });
  assert.deepEqual(await call("attach.bind", { subject: doc, target: note, read: { title: "A document" } }), bound, "a repeated attach adds none");
  assert.deepEqual(await call("attach.candidates", { subject: doc }), { items: [{ subject: note, current: true }], next_cursor: null });
  // A plugin reads a person's file with the platform's readers (`services.materials.extract`), Office included, and says no by name beforehand.
  const file = (file_name: string, bytes: Uint8Array) => call<{ note: { id: string; title: string }; partial: boolean }>("notes.from-file", { file_name, data_base64: Buffer.from(bytes).toString("base64") });
  const fromFile = await file("Quote.docx", wordDocument("120 chairs by Friday"));
  assert.deepEqual([fromFile.note.title, fromFile.partial], ["Quote.docx", false]);
  assert.match((await call<{ content: string }>("notes.read", { subject_id: fromFile.note.id })).content, /120 chairs by Friday/u);
  await assert.rejects(file("Rehearsal.mp4", Buffer.from("not a movie")), { code: "notes.file_unsupported", text_key: "notes.error.file-unsupported", text_args: { name: "Rehearsal.mp4" } });
  await assert.rejects(file("Archive.zip", Buffer.from("PK")), { code: "notes.file_unsupported" }, "a ZIP is for readDocuments, not extract");
  for (const locale of ["en", "zh", "ja"]) {
    const { messages } = JSON.parse(readFileSync(new URL(`locales/${locale}.json`, SAMPLE), "utf8"));
    const statuses = await runWithLocale(locale, () => call<{ focus: { status_label: string }; next: { status_label: string }[] }>("resume.summary", {}));
    assert.equal(statuses.focus.status_label, messages["notes.status.attached"], locale);
    assert.equal(statuses.next[0]?.status_label, messages["notes.status.unattached"], locale);
    assert.notEqual(statuses.focus.status_label, statuses.next[0]?.status_label, "the imported document has text but no links");
    const health = await runWithLocale(locale, () => call<{ message: string }>("health", {}));
    assert.equal(health.message, messages["notes.health.ready"], locale);
  }
  const settings = await call<{ values: { key: string; value: unknown; source: string }[] }>("settings.read", { keys: ["greeting"] });
  assert.deepEqual(settings.values.map(({ key, value, source }) => ({ key, value, source })), [{ key: "greeting", value: "Hello", source: "provider_default" }]);
  // Decision 132: a page shows what the sample declares, asking the platform and not the sample by name.
  const surfaces = async <O>(definition: { capability_id: string }, input: unknown) =>
    await home.host.actionClient(project.reference).invoke({ ...person, permissions: [...person.permissions, "dataset:read", "images:read"] }, { capability_id: definition.capability_id, provider_id: SURFACES_PROVIDER_ID }, input) as O;
  const { blocks } = await surfaces<{ blocks: SurfaceBlockOffer[] }>(surfaceCompositionActions.blocks, {});
  assert.deepEqual(blocks.find(block => block.plugin_id === PLUGIN), { plugin_id: PLUGIN, block_id: "daily", title: { owner: PLUGIN, key: "notes.presentation.daily" }, gives: "series", look: "columns" });
  assert.deepEqual(blocks.filter(block => block.plugin_id !== PLUGIN).map(block => block.block_id).sort(), ["figure", "recent", "tally"], "the built-in plugins' blocks come the same way");
  const { results: [daily] } = await surfaces<{ results: SurfaceBlockResult[] }>(surfaceCompositionActions.readBlocks, { blocks: [{ plugin_id: PLUGIN, block_id: "daily" }] });
  assert.ok(daily?.state === "ok");
  assert.deepEqual([(daily.answer as PresentationBlockSeries).points.map(point => point.value), daily.looks], [[2], ["columns", "list"]], "two notes were made today");
  // The write behind a trusted decision is refused when the person's own call carries no decision.
  await assert.rejects(call("notes.clear", {}), { code: "actions.forbidden" });

  // MCP: the project connection gathers every resume summary in the directory, the sample's as its own section via MolisWorkServer.
  const runtime = "runtime:sample-standing";
  await home.grant(runtime, project.project_id, [view("resume.summary")].map((item: ActionView) => ({ capability_id: item.capability_id })));
  const mcp = await home.mcp(runtime, project.project_id);
  const discovered = await mcp.client.discover(mcp.caller);
  const summary = discovered.find(item => item.provider.plugin_id === PLUGIN && isResumeSummaryAction(item.action));
  assert.ok(summary, "the resume summary is in the Runtime's directory");
  const answer = await mcp.client.invoke(mcp.caller, { capability_id: summary.capability_id, provider_id: summary.provider.provider_id }, {});
  assert.equal((answer as { focus: { subject: { id: string } } | null }).focus?.subject.id, made.note.id);

  // P1-4: real MolisWorkServer context_resolve aggregates the sample plugin's resume.summary section.
  const runtimeContext = { runtime_id: "codex", stable_work_context_id: "sample-standing-ctx", host_declares_stable: true };
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, catalog => {
    catalog.bindRuntimeContext({ context: runtimeContext, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID });
  });
  await home.grant("runtime:codex", project.project_id, [view("resume.summary")].map((item: ActionView) => ({ capability_id: item.capability_id })));
  const runtimeServer = new MolisWorkServer("runtime", {
    databasePath: project.database_path, projectId: project.project_id, webBaseUrl: home.origin,
  }, {
    homeDirectory: home.home,
    runtimeContext,
  }, home.host);
  t.after(() => runtimeServer.close());
  const resolved = JSON.parse(await runtimeServer.callTool("molis_work_v1_context_resolve", {})) as {
    resume: { sections: Array<{ plugin_id: string; focus: { subject: { id: string } } | null }> };
  };
  const sampleSection = resolved.resume.sections.find(section => section.plugin_id === PLUGIN);
  assert.ok(sampleSection, "MolisWorkServer context_resolve includes third-party sample resume.summary section");
  assert.equal(sampleSection.focus?.subject.id, made.note.id);

  const linkRequest = { subject: doc, name: "Linked note", request_id: "linked:1" };
  const createLinked = (request_id: string) => call<{ targets: typeof note[] }>("attach.create", { ...linkRequest, request_id });
  const linked = (await createLinked(linkRequest.request_id)).targets[0]!;
  assert.notEqual(linked.id, note.id);

  // P1-4: full trusted decision flow (the management MCP reads the request, the person reads and decides it in the workbench) redeems notes.clear
  // atomically in SQLite.
  const management = new MolisWorkServer("management", { databasePath: project.database_path, projectId: project.project_id, webBaseUrl: home.origin }, undefined, home.host);
  t.after(() => management.close());
  const clearView = view("notes.clear");
  const lookup = { action: { capability_id: clearView.capability_id, provider_id: clearView.provider.provider_id }, request_id: "clear-all" };
  const approvals = `/projects/${encodeURIComponent(project.project_id)}/api/project-approvals`;
  const throughMcp = JSON.parse(await management.callTool("molis_work_v1_review_request", { database_path: project.database_path, project_id: project.project_id, ...lookup })) as ReviewRequest;
  assert.equal(throughMcp.choices[0]?.id, "clear");
  // The sample words its summary in the reader's language, and what was read is part of the version: the person decides the one their page read.
  const reviewRequest = await home.web.post<ReviewRequest>(approvals + "/request", lookup);
  assert.equal(reviewRequest.reference.id, throughMcp.reference.id, "one request, whoever reads it");
  const decided = await home.web.post<{ record?: { decision?: string }; replayed?: boolean }>(approvals + "/decide", {
    reference: reviewRequest.reference,
    choice_id: "clear",
    request_key: "sample-clear-1",
  });
  assert.equal(decided.record?.decision, "clear");
  assert.equal(decided.replayed, false);
  const afterClear = await call<{ focus: unknown }>("resume.summary", {});
  assert.equal(afterClear.focus, null, "notes.clear atomically emptied sample notes under trusted decision");
  assert.deepEqual(removed, [note, { kind: note.kind, id: fromFile.note.id }, linked], "every removed note is reported once");
  const cleared = { code: "notes.attachment_changed", text_key: "notes.error.attachment-cleared" };
  await assert.rejects(createLinked(linkRequest.request_id), cleared);
  assert.deepEqual(await call("attach.list", { subject: doc }), { targets: [] }, "a late retry must not recreate a cleared note");
  const next = await createLinked("linked:2");
  assert.equal(next.targets.length, 1);
  assert.notEqual(next.targets[0]?.id, linked.id);
  await assert.rejects(createLinked(linkRequest.request_id), cleared);
  assert.deepEqual(await createLinked("linked:2"), next);

  // P1-1: dynamic Workbench settings discovery exposes the sample plugin without hardcoding PAGE_REGISTRATIONS,
  // and the person can write its setting and redeem its trusted decision via Workbench HTTP (PEQ-05).
  const appearancePage = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(appearancePage.status, 200);
  const appearanceHtml = await appearancePage.text();
  assert.ok(appearanceHtml.includes(`/settings/${PLUGIN}`), "Workbench settings sidebar dynamically lists third-party settings_entries plugin");
  const sampleSettingsPage = await fetch(`${home.origin}/settings/${PLUGIN}?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(sampleSettingsPage.status, 200);
  const settingsHtml = await sampleSettingsPage.text();
  assert.match(settingsHtml, /Hello/);
  const currentSetting = await call<{ values: Array<{ key: string; revision: string; value: unknown }> }>("settings.read", { keys: ["greeting"] });
  const writtenSetting = await home.web.post<{ values: Array<{ key: string; value: unknown }> }>("/api/settings/plugin-entries/write", {
    ...settingsInstallation(settingsHtml), plugin_id: PLUGIN, project_id: project.project_id,
    key: "greeting", layer: "project", change: { set: "Workbench Greeting" },
    expected_revision: currentSetting.values[0]!.revision, request_id: "sample-wb-set-1",
  });
  assert.equal(writtenSetting.values[0]?.value, "Workbench Greeting", "PEQ-05: sample plugin setting writable via Workbench HTTP");
  const updatedSettingsPage = await fetch(`${home.origin}/settings/${PLUGIN}?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(updatedSettingsPage.status, 200);
  assert.match(await updatedSettingsPage.text(), /Workbench Greeting/, "PEQ-05: updated sample setting rendered on Workbench settings page");

  await call("notes.create", {});
  const webReview = await home.web.post<ReviewRequest>(`/projects/${project.project_id}/api/project-approvals/request`, {
    action: { capability_id: clearView.capability_id, provider_id: clearView.provider.provider_id },
    request_id: "clear-via-web",
  });
  assert.equal(webReview.choices[0]?.id, "clear", "PEQ-05: sample trusted decision request served via Workbench HTTP");
  const webDecided = await home.web.post<{ record?: { decision?: string }; replayed?: boolean }>(`/projects/${project.project_id}/api/project-approvals/decide`, {
    reference: webReview.reference, choice_id: "clear", request_key: "sample-web-clear-1",
  });
  assert.equal(webDecided.record?.decision, "clear", "PEQ-05: sample trusted decision redeemed via Workbench HTTP");
  assert.equal(webDecided.replayed, false);
  const afterWebClear = await call<{ focus: unknown }>("resume.summary", {});
  assert.equal(afterWebClear.focus, null, "PEQ-05: Workbench HTTP trusted decision atomically cleared sample notes");
});

const SANDBOX_SUMMARY = "Signed sandbox greeting";
const SIGNED_SANDBOX_ID = "4efd35d8-a9d0-487b-8e6c-652464c132d5";
/** The standing package's action ids are its own words under `standing.`; a test names one by the part after it. */
const standing = (name: string) => "standing." + name;
const STANDING_RECEIVE_STATION = "standing-cards";
const STANDING_USE = { use_id: "proofread", title: "Notebook proofreading" } as const;
const STANDING_CARD_TYPE = "fe85fbce-81e7-4e64-8da6-59c6d6ce1ad0";
const STANDING_CODE = `
const PLUGIN = ${JSON.stringify(SIGNED_SANDBOX_ID)}, USE = ${JSON.stringify(STANDING_USE.use_id)}, USE_TITLE = ${JSON.stringify(STANDING_USE.title)};
const CARD_TYPE = ${JSON.stringify(STANDING_CARD_TYPE)};
const fail = (code, message) => Object.assign(new Error(message), { code });
export default {
  start(context) {
    const storage = context.services.storage;
    const readState = () => {
      const raw = storage.get('state');
      return raw ? JSON.parse(raw) : { greeting: 'Welcome', revision: 1, items: [{ id: 'card-1', title: 'Sandbox card', bindings: [] }] };
    };
    const writeState = state => { state.revision += 1; storage.set('state', JSON.stringify(state)); return state; };
    const settingValues = state => ({ values: [{ key: 'greeting', revision: String(state.revision), state: 'ok', value: state.greeting, source: 'project',
      layers: { provider_default: 'Welcome', project: state.greeting } }] });
    const attachedTo = (state, key) => ({ targets: state.items.filter(item => item.bindings.includes(key)).map(item => ({ kind: 'sandbox_card', id: item.id })) });
    const card = (state, id) => { const item = state.items.find(item => item.id === id); if (!item) throw fail('actions.missing', 'No such card'); return item; };
    // The use's one place is the plugin's own: which rule it uses there is kept in the plugin's storage.
    const slotKey = 'judgment-slot:' + USE;
    const storedSlot = () => { const raw = storage.get(slotKey); return raw ? JSON.parse(raw) : { rule: null, enabled: false, revision: null }; };
    const slots = () => ({ use_id: USE, slots: [{ slot_id: USE, title: USE_TITLE, ...storedSlot() }] });
    const handlers = {
      'standing.judgment.slots': () => slots(),
      'standing.judgment.slots.change': async (caller, input) => {
        const rule = input.rule ?? storedSlot().rule;
        if (input.enabled) await context.services.judgments.check(USE, rule);
        await caller.beforeEffect();
        storage.set(slotKey, JSON.stringify({ rule, enabled: input.enabled, revision: crypto.randomUUID() }));
        return slots();
      },
      'standing.note.choose': async (caller, input) => {
        const { rule, enabled } = storedSlot();
        if (!rule || !enabled) throw fail('actions.binding_required', 'No rule is used here');
        const result = await context.services.judgments.judge({ use_id: USE, rule, content: input.content });
        await caller.beforeEffect();
        return { status: result.status, suggested_behavior_ids: result.suggested_behavior_ids };
      },
      // The record is kept by the plugin itself (services.fixedVersions); the 成果库 lists it and reads its body from the plugin.
      'standing.artifact.save': async (_caller, input) => (await context.services.fixedVersions.fix({ object_kind: 'sandbox_card', object_id: 'standing-card-' + input.word,
        artifact_type_id: CARD_TYPE, schema_version: 1, title: 'Notebook record', content: { json: { special_topic: input.word } }, source_revision: '1' })).version.version_uuid,
      'standing.artifact.preview': async (_caller, input) => ({ subject: { kind: 'artifact', id: input.artifact.version_uuid }, revision: String(input.artifact.version),
        title: input.artifact.title, media_type: 'text/plain', encoding: 'utf8',
        data: (await context.services.fixedVersions.readJson(input.artifact.version_uuid, CARD_TYPE)).special_topic, truncated: false }),
      'standing.settings.read': () => settingValues(readState()),
      'standing.settings.write': (_caller, input) => {
        const state = readState();
        if (input.expected_revision !== String(state.revision)) throw fail('actions.conflict', 'revision changed');
        state.greeting = 'set' in input.change ? String(input.change.set) : 'Welcome';
        return settingValues(writeState(state));
      },
      'standing.cards.read': (_caller, input) => {
        const state = readState(), item = card(state, input.subject_id);
        return { subject: { kind: 'sandbox_card', id: item.id }, revision: String(state.revision),
          title: item.title, content: item.body || item.title, truncated: false, next_cursor: null, open: { surface: PLUGIN, id: item.id } };
      },
      'standing.cards.offers': (_caller, { subject }) => {
        const item = card(readState(), subject.id);
        return { offers: ['revise', 'keep'].map(offer_id => ({ offer_id, title: offer_id, action: { capability_id: 'standing.artifact.save' },
          input: { word: item.title } })) };
      },
      ${JSON.stringify(STANDING_RECEIVE_STATION + ".content.receive")}: (_caller, input) => {
        const state = readState();
        let item = state.items.find(item => item.request === input.request_id);
        if (!item) {
          item = { id: 'received-' + state.items.length, title: input.title, body: input.body, request: input.request_id, bindings: [] };
          state.items.push(item);
          writeState(state);
        }
        return { subject: { kind: 'sandbox_card', id: item.id }, title: item.title };
      },
      'standing.cards.search': () => {
        const state = readState();
        return { collection_revision: String(state.revision), next_cursor: null, entries: state.items.map(item => ({
          subject: { kind: 'sandbox_card', id: item.id }, revision: String(state.revision), title: item.title,
          summary: item.title, updated_at: null, content: 'summary', open: { surface: PLUGIN, id: item.id },
        })) };
      },
      'standing.resume.summary': () => {
        const state = readState(), first = state.items[0];
        return {
          title: 'Sandbox cards',
          focus: first ? { subject: { kind: 'sandbox_card', id: first.id }, title: first.title, next_hint: '', status_label: 'active', open: { surface: PLUGIN, id: first.id } } : null,
          next: [],
          progress: { next_cursor: null, total: state.items.length, done: 0, items: state.items.map(item => ({ id: item.id, title: item.title, status: 'open', next_hint: 'Prepare sandbox card',
            pending_decision_count: 0, updated_at: '2026-11-20T12:00:00Z' })) },
        };
      },
      'standing.attach.list': (_caller, input) => attachedTo(readState(), input.subject.kind + ':' + input.subject.id),
      'standing.attach.bind': (_caller, input) => {
        const state = readState(), key = input.subject.kind + ':' + input.subject.id, item = card(state, input.target.id);
        if (!item.bindings.includes(key)) { item.bindings.push(key); writeState(state); }
        return attachedTo(state, key);
      },
      'standing.attach.release': (_caller, input) => {
        const state = readState(), key = input.subject.kind + ':' + input.subject.id, item = card(state, input.target.id);
        item.bindings = item.bindings.filter(entry => entry !== key);
        writeState(state);
        return attachedTo(state, key);
      },
      'standing.attach.candidates': (_caller, input) => {
        const state = readState(), key = input.subject.kind + ':' + input.subject.id;
        return { next_cursor: null, items: state.items.map(item => ({ subject: { kind: 'sandbox_card', id: item.id }, current: item.bindings.includes(key) })) };
      },
      'standing.attach.create': (_caller, input) => {
        const state = readState(), key = input.subject.kind + ':' + input.subject.id;
        const item = { id: 'card-' + (state.items.length + 1), title: input.name, bindings: [key] };
        state.items.push(item);
        writeState(state);
        return { targets: [{ kind: 'sandbox_card', id: item.id }] };
      },
    };
    return { views: [], actions: Object.entries(handlers).map(([capability_id, handle]) => ({ capability_id, version: 1, handle })) };
  },
};
`;

function signedStandingPackage(publisher = packageAuthor()): PluginPackageBundle {
  const kind = { kind: "sandbox_card", title: "Sandbox card", glyph: "bookmark" };
  const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], subject_kinds: [] } as const;
  const recommendation = { status: { enum: ["ok", "needs_review"] }, suggested_behavior_ids: { type: "array", items: { enum: ["revise", "keep"] } } };
  const content = { type: "object", properties: { content: { type: "string", minLength: 1 } }, required: ["content"] };
  const choose = { capability_id: standing("note.choose"), operation: "command", action: { ...common, title: "Choose an editorial step", description: "Ask the proofreading rule for the next step.",
    kind: "operation", effect: "local_write", scheduling: "concurrent", permissions: ["judgments:use", "storage:private"], input_schema: content,
    output_schema: { type: "object", properties: recommendation, required: ["status", "suggested_behavior_ids"] } } };
  const use: JudgmentUse = { use_id: STANDING_USE.use_id, title: STANDING_USE.title, description: "Choose an editorial next step", trigger: "When the writer requests a review", subject_kinds: [kind.kind],
    options: [{ key: "revise", title: "Revise the note" }, { key: "keep", title: "Keep the note" }],
    default_rule: { function_key: "standing_proofread", name: STANDING_USE.title, instructions: "Choose revise if the note needs corrections", subject_kinds: [kind.kind], joins: [HOME_DOCK_USE_ID],
      options: [{ key: "revise", description: "Revise the note" }, { key: "keep", description: "Keep the note" }] } };
  const slots = defineJudgmentSlotActions(use, { capability_id: standing("judgment.slots"), title: "Where the proofreading rule is used", description: "Read which rule proofreads.", permissions: ["storage:private"] },
    { capability_id: standing("judgment.slots.change"), title: "Change the proofreading rule", description: "Use another rule for proofreading, or none.", permissions: ["storage:private", "judgments:use"], scheduling: "concurrent" });
  const save = { capability_id: standing("artifact.save"), operation: "command", action: { ...common, title: "Save a notebook card", description: "Keep the wording as a fixed notebook record.",
    kind: "operation", effect: "local_write", scheduling: "concurrent", permissions: ["storage:private", "artifact:write"],
    input_schema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] }, output_schema: { type: "string" },
    agent_scenario: { id: "editing", title: "Notebook editing", instructions: "Present the proposed wording before saving the card.",
      review: { kind: "accept-edit", title: "Accept the proposed wording", fields: [{ field: "word", label: "Proposed wording" }] } } } };
  const preview = defineArtifactPreviewAction(standing("artifact.preview"), "Notebook card", ["artifact:read"]);
  const reader = defineSubjectContextAction(standing("cards.read"), kind.kind, kind.title, ["storage:private"]);
  const offers = defineSubjectOffersAction(standing("cards.offers"), [kind.kind], "Editorial options", ["storage:private"],
    ["revise", "keep"].map(offer_id => ({ offer_id, title: offer_id, action: { capability_id: save.capability_id } })));
  const { receive } = defineWorkflowContentActions({ id: STANDING_RECEIVE_STATION, title: "Card collection", icon: "bookmark", subject_kind: kind.kind, read_permissions: [], write_permissions: ["storage:private"] });
  const search = defineSearchEntriesAction(standing("cards.search"), [{ ...kind, surface: SIGNED_SANDBOX_ID }], "Cards", ["storage:private"]);
  const resume = defineResumeSummaryAction(standing("resume.summary"), [kind.kind], "Sandbox cards", ["storage:private"]);
  const relations = PLACEMENT_RELATION_ROLES.map(role => definePlacementRelationAction("card", role, standing("attach." + role), {
    kinds: [], title: role, description: role, permissions: ["storage:private"],
    ...(role === "list" ? { target: { kind: kind.kind, noun: "Sandbox card" } } : {}),
  }));
  const settings = defineSettingsActions({ scope: "project",
    read: { capability_id: standing("settings.read"), title: "Read the greeting", description: "Read the greeting setting.", permissions: ["storage:private"] },
    write: { capability_id: standing("settings.write"), title: "Change the greeting", description: "Change the greeting setting.", permissions: ["storage:private"], effect: "local_write" } });
  return codeBundle(publisher, (files: PackageFiles, manifest: PluginManifest) => {
    Object.assign(manifest, {
      name: "Signed Sandbox Standing",
      permissions: [
        { permission: "storage:private", reason: "Keep the cards" }, { permission: "judgments:use", reason: "Ask the proofreading rule" },
        { permission: "artifact:read", reason: "Preview notebook records" }, { permission: "artifact:write", reason: "Keep notebook records" },
      ],
      actions: [choose, slots.slots, slots.change, save, preview, reader, offers, receive, search, resume, ...relations, settings.read, settings.write],
      judgment_uses: [use],
      artifacts: { produces: [{ artifact_type_id: STANDING_CARD_TYPE, schema_version: 1, title: "Notebook card",
        preview: { capability_id: preview.capability_id }, searchable_fields: ["special_topic"] }], consumes: [] },
      // A plugin keeps the 成果 it fixes in its own partition library (batch 111, `services.fixedVersions`).
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private",
        schema: "CREATE TABLE standing_cards (id INTEGER PRIMARY KEY);" } },
      ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "sandbox-standing" } },
      settings_entries: {
        entries: [{ key: "greeting", title: { key: "sandbox-standing.greeting" }, summary: { key: "sandbox-standing.greeting-summary" }, layers: ["project"], schema: { type: "string", maxLength: 80 } }],
        read: { capability_id: settings.read.capability_id }, write: { capability_id: settings.write.capability_id },
      },
      methods: [packageMethod("review-role", "Review notebook", "Review a fixed notebook card")],
    });
    files["skills/review-role/SKILL.md"] = "Compare the proposed wording with the original.";
    files["index.mjs"] = STANDING_CODE;
    files["locales/en.json"] = JSON.stringify({
      format_version: 1, owner: manifest.plugin_uuid, locale: "en",
      messages: { "sandbox-standing.greeting": "Greeting", "sandbox-standing.greeting-summary": SANDBOX_SUMMARY },
    });
  }, { pluginId: SIGNED_SANDBOX_ID });
}

test("Home dock judges with the joins enabled in each project, across install and disable", sandboxTimeout, async t => {
  const evaluations: { keys: string[]; hash: string }[] = [];
  let duringEvaluation: (() => Promise<void>) | undefined;
  const home = await openTestHome(t, { host: { functions: { provider: { async evaluate(record, content) {
    assert.equal(record.primitive, "choice");
    evaluations.push({ keys: record.criteria.map(option => option.key).sort(), hash: record.config_hash });
    await duringEvaluation?.();
    const choice = content.includes("Inbox in B") ? INBOX_DONE_OPTION_ID : "revise";
    return { primitive: "choice", choice, holds: null, probability: null, score: null, legend: null, probabilities: { [choice]: 1 }, confidence: null, model: "fixture-model" };
  } } } } });
  const plugins = ["feed", "inbox"].map(builtinPluginUuid);
  const project = await home.createProject("Home dock A", plugins);
  const other = await home.createProject("Home dock B", plugins);
  const client = home.host.actionClient(project.reference), clientB = home.host.actionClient(other.reference);
  const personB = await home.host.localPersonContext(other.reference);
  const dock = () => withFunctionsService(home.home, service => service.getByKey(SYSTEM_HOME_DOCK_FUNCTION_KEY))!;
  const binding = { function_key: SYSTEM_HOME_DOCK_FUNCTION_KEY };
  await client.invoke(await home.host.localPersonContext(project.reference), { capability_id: "home.judgment.write" }, binding);
  await clientB.invoke(personB, { capability_id: "home.judgment.write" }, binding);
  const inboxId = await home.host.withProject(other.reference, async ({ store, project_id }) => {
    const source = (await createLocalFeedSourceService(store.db, project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/dock", research_source: "project-joins" } })).source;
    const feed = createLocalFeedApplication(store.db);
    const item = feed.ingestItem({ source, externalId: "inbox-b", title: "Inbox in B", summary: "Review", body: "Check this item", occurredAt: new Date().toISOString(), attention: false }).item;
    return attentionEntryKey(feed.ensureInboxEntryForFeedItem(project_id, item.item_id, "manual").entry);
  });
  const before = dock();
  assert.ok(before.subject_kinds.includes("inbox_entry") && before.option_map[INBOX_DONE_OPTION_ID]);
  withFunctionsService(home.home, service => service.addSample(before.id, { input: "My saved example" }));

  const inboxKeys = [INBOX_DONE_OPTION_ID, INBOX_DISMISS_OPTION_ID].sort();
  const inboxTargets = inboxKeys.map(key => before.option_map[key]!).sort();
  const ruleRef = ruleFunctionReference(before);
  const recommendations = (directory: readonly ActionView[]) => {
    const matches = directory.filter(view => view.capability_id === ruleRef.capability_id && view.provider.provider_id === ruleRef.provider_id);
    assert.equal(matches.length, 1);
    return judgmentRecommendationKeys(matches[0]!)?.sort();
  };
  const judgeInbox = async () => {
    const { judgments } = await clientB.invoke(personB, { capability_id: "home.judgment.evaluate" },
      { subjects: [{ kind: "inbox_entry", id: inboxId }] }) as { judgments: JudgmentRecord[] };
    assert.deepEqual(evaluations.at(-1)?.keys, inboxKeys);
    assert.equal(judgments[0]?.outcome, "ok");
    assert.deepEqual(judgments[0]?.suggested_behavior_ids, [before.option_map[INBOX_DONE_OPTION_ID]]);
    assert.equal(judgments[0]?.function_config_hash, before.config_hash);
  };
  await judgeInbox();

  const base = `/projects/${project.project_id}/api/plugin-trust`;
  const { preview_id } = await home.web.post<{ preview_id: string }>(base + "/install/preview", { bundle: signedStandingPackage() });
  await home.web.post(base + "/install/confirm", { preview_id, consent: true });
  const joined = dock();
  assert.ok(joined.subject_kinds.includes("sandbox_card"));
  assert.ok(joined.primitive === "choice" && joined.criteria.some(option => option.key === "revise" && option.description === "Revise the note"));
  const person = await home.host.localPersonContext(project.reference);
  const source = (await client.discover(person)).find(view => view.capability_id === standing("cards.offers"));
  assert.ok(source, "the installed package registered its offers");
  const expected = subjectOfferChoiceKey({ capability_id: source.capability_id, provider_id: source.provider.provider_id },
    { offer_id: "revise", title: "revise", action: { capability_id: standing("artifact.save") } });
  const { judgments } = await client.invoke(person, { capability_id: "home.judgment.evaluate" },
    { subjects: [{ kind: "sandbox_card", id: "card-1" }] }) as { judgments: JudgmentRecord[] };
  assert.equal(judgments[0]?.outcome, "ok");
  assert.deepEqual(judgments[0]?.suggested_behavior_ids, [expected]);

  assert.deepEqual(evaluations.at(-1)?.keys, [...inboxKeys, "keep", "revise"].sort());
  assert.equal(judgments[0]?.function_config_hash, evaluations.at(-1)?.hash);
  await judgeInbox();
  const joinedTargets = [...inboxTargets, expected, joined.option_map.keep!].sort();
  assert.deepEqual(recommendations(await client.discover(person)), joinedTargets);
  const homePerson = await home.host.localPersonContext();
  assert.deepEqual(recommendations(await home.host.homeActionClient().discover(homePerson)), joinedTargets);
  assert.deepEqual(recommendations(await clientB.discover(personB)), inboxTargets);

  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  duringEvaluation = () => { started.resolve(); return resume.promise; };
  const inFlight = judgeInbox();
  try {
    await Promise.race([started.promise, inFlight]);
    await home.web.post(base + "/installed/disable", { plugin_id: SIGNED_SANDBOX_ID });
  } finally {
    duringEvaluation = undefined;
    resume.resolve();
    await inFlight;
  }
  assert.deepEqual(recommendations(await client.discover(person)), inboxTargets);
  assert.deepEqual(recommendations(await clientB.discover(personB)), inboxTargets);
  await judgeInbox();
  const after = dock();
  assert.deepEqual(after.subject_kinds, before.subject_kinds);
  assert.deepEqual(after.criteria, before.criteria);
  assert.deepEqual(after.option_map, before.option_map);
  assert.deepEqual(after.samples.map(sample => sample.input), ["My saved example"]);

  const installation = async () => {
    const overview = await home.web.get<{ plugins: ProjectPluginInstalledView[] }>(base + "/overview");
    return overview.plugins.find(row => row.plugin_id === SIGNED_SANDBOX_ID)!;
  };
  await home.web.post(base + "/installed/enable", { plugin_id: SIGNED_SANDBOX_ID, expected_installation: projectInstallation(await installation()) });
  assert.equal(dock().option_map.revise, expected);
  await home.web.post(base + "/installed/uninstall", { plugin_id: SIGNED_SANDBOX_ID, keep_data: true, target: (await installation()).uninstall_target });
  assert.deepEqual(dock().criteria, before.criteria);
  assert.deepEqual(dock().subject_kinds, before.subject_kinds);
  assert.deepEqual(dock().option_map, before.option_map);
});

test("P1-1: signed third-party sandbox package gets settings_entries (Workbench UI), resume_summary (MCP) and placement_relation", { ...sandboxTimeout, timeout: 90_000 }, async t => {
  const sendTitle = "Notebook delivery", sendBody = "Content delivered from the open card";
  const home = await openTestHome(t, { host: { functions: { provider: { async evaluate(record) {
    return { primitive: record.primitive, choice: "revise", holds: null, probability: null, score: null, legend: null, probabilities: {}, confidence: null, model: "fixture-model" };
  } } } } });
  const project = await home.createProject("Signed Sandbox Standing");
  const folder = await realpath(await mkdtemp(join(tmpdir(), "signed-wt-ws-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, catalog =>
    catalog.commit(() => catalog.changeDirectories({
      project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID,
      change: { kind: "set_default", target: { workspace_path: folder } },
      expected_revision: catalog.projectDirectories(project.project_id).revision,
    })),
  );

  const publisher = packageAuthor("PSD-03");
  const projectClient = home.host.actionClient(project.reference);
  const installCaller = { ...sandboxPerson(), project_id: project.project_id };
  const preview = await projectClient.invoke(installCaller, ref(pluginInstallActions.preview), { bundle: signedStandingPackage(publisher) }) as { preview_id: string };
  await projectClient.invoke(installCaller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const overview = await home.web.get<{ plugins: { plugin_id: string; install_id: string }[] }>(`/projects/${project.project_id}/api/plugin-trust/overview`);
  const projectInstall = overview.plugins.find(plugin => plugin.plugin_id === SIGNED_SANDBOX_ID)!;
  const person = await home.host.localPersonContext(project.reference);
  const views = (await projectClient.discover(person)).filter(item => item.provider.plugin_id === SIGNED_SANDBOX_ID);
  const byId = (name: string) => views.find(item => item.capability_id === standing(name))!;

  const declared = home.host.judgmentUses(project.reference).find(row => row.provider.plugin_install_id === projectInstall.install_id)?.uses[0];
  assert.deepEqual(declared?.default_rule?.options.map(option => option.key), ["revise", "keep"]);
  const rule = withFunctionsService(home.home, service => service.getByKey(declared!.default_rule!.function_key));
  assert.ok(rule);
  const placeOf = async () => ((await projectClient.invoke(person, functionContextActions.places, { id: rule.id })) as { places: JudgmentRulePlace[] }).places.find(item => item.provider_id === SIGNED_SANDBOX_ID)!;
  const place = await placeOf();
  assert.partialDeepStrictEqual(place, { use_id: STANDING_USE.use_id, state: "none", availability: { available: true } });
  await projectClient.invoke(person, functionContextActions.configure, { id: rule.id, use_id: place.use_id, provider_id: place.provider_id, slot_id: place.slot_id, enabled: true });
  assert.equal((await placeOf()).state, "on");
  const choose = byId("note.choose");
  const judged = await projectClient.invoke(person, { capability_id: choose.capability_id, provider_id: choose.provider.provider_id }, { content: "Please proofread" });
  assert.deepEqual((judged as { suggested_behavior_ids: string[] }).suggested_behavior_ids, ["revise"]);

  const findRecord = () => projectClient.invoke(person, searchActions.query, { query: "mineralogyonereview" }) as Promise<SearchQueryResponse>;
  const record = () => home.host.withProject(project.reference, runtime =>
    runtime.artifacts.query.listArtifactVersions(project.project_id, ownerLineId(SIGNED_SANDBOX_ID, "sandbox_card", "standing-card-mineralogyonereview")));
  assert.deepEqual(await record(), []);
  const before = await findRecord();
  const writer = byId("artifact.save");
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() }); assert.ok(browser);
  try {
    await exerciseReview(t, home, project.reference, writer, { word: "mineralogyonereview" }, browser);
    const saved = await record();
    assert.equal(saved.length, 1);
    const version = saved[0]!;
    // The 成果库 indexes the version its owner keeps; the body is the owner's, by the version's UUID.
    assert.deepEqual([version.content_kind, version.content_ref, version.payload], ["reference", version.version_uuid, null]);
    assert.deepEqual(JSON.parse(Buffer.from(openAssetBlobStore(home.home).bytesSync(version.version_uuid)).toString("utf8")), { special_topic: "mineralogyonereview" });
    const match = (result: SearchQueryResponse) => result.hits.find(hit => hit.subject.kind === "artifact" && hit.subject.id === version.version_uuid);
    assert.equal(match(before), undefined);
    const found = match(await findRecord());
    assert.ok(found, "PSD-03 M12: system search found the immutable output by the producer's payload field");
    assert.equal(found.locator.field, "summary");
    assert.equal(found.open?.id, `/artifacts/versions/${version.version_uuid}`);
    const receive = "/projects/" + project.project_id + "/api/mainline/receive";
    const targets = await home.web.post<{ targets: Array<{ place: string; title: string }> }>(receive + "/targets", {});
    const station = targets.targets.find(target => target.title === "Card collection");
    assert.ok(station);
    await addProjectPlugin(home.web, project.project_id, builtinPluginUuid("feed"));
    const feedItem = await home.host.withProject(project.reference, async ({ store }: { store: LocalProjectDatabase }) => {
      const source = (await createLocalFeedSourceService(store.db, project.project_id).register({ kind: "web_query", query: "Notebook" })).source;
      return createLocalFeedApplication(store.db).ingestItem({ source, externalId: "notebook-delivery", title: sendTitle,
        summary: sendBody, body: sendBody, occurredAt: new Date().toISOString(), attention: false }).item;
    });
    const page = await browser.page();
    await page.viewport(1440, 960);
    await page.command("Page.navigate", { url: home.origin + "/projects/" + project.project_id + "/" });
    // The signed-tool review left a conversation selected. Its tasks are local
    // to that conversation. Open the project's completed item from Home.
    const event = '[data-work-event*="' + feedItem.item_id + '"]';
    await page.wait("Number(document.querySelector('[data-info-tab=done] [data-n]')?.textContent) > 0");
    await page.wait("document.querySelector(" + JSON.stringify("[data-work-list-rows=done] " + event) + ")");
    await page.click("[data-work-state]");
    // What is done is folded behind its count.
    await page.click("[data-work-overview-open]");
    await page.click("[data-work-overview] " + event);
    await page.wait("document.querySelector('[data-assistant-panel]')?.checkVisibility()");
    await page.wait("document.querySelector('[data-info-tab=info]')?.getAttribute('aria-selected') === 'true'");
    // The information tab opens before the owner paints the Feed object. That paint can replace the result buttons.
    const card = `[data-assistant-event-card] [data-event-card="feed_item:${feedItem.item_id}"]`;
    await page.wait(`document.querySelector('${card} [data-card-body]')?.textContent.includes(${JSON.stringify(sendTitle)})`);
    const menuButton = card + " [data-event-receive-more]";
    await page.click(menuButton);
    const receiver = card + ' [data-event-receive-menu] [data-event-receive="' + station.place + '"]';
    await page.wait("document.querySelector(" + JSON.stringify(receiver) + ")?.textContent.includes('Card collection')");
    await page.command("Network.enable");
    const [receipt] = await Promise.all([
      browser.event("Network.responseReceived", ({ response }, session) =>
        session === page.sessionId && (response as { url: string }).url === home.origin + receive),
      page.click(receiver),
    ]);
    assert.equal((receipt.response as { status: number }).status, 200, "the selected station accepted the placement");
    await page.wait("document.querySelector(" + JSON.stringify(menuButton) + ")?.textContent.includes('Card collection')");
    const search = byId("cards.search");
    const directory = await projectClient.invoke(person, { capability_id: search.capability_id, provider_id: search.provider.provider_id }, { cursor: null, limit: 40 }) as { entries: Array<{ title: string; subject: { id: string } }> };
    const matches = directory.entries.filter(item => item.title === sendTitle);
    assert.equal(matches.length, 1, "one click delivers one card");
    const delivered = matches[0];
    assert.ok(delivered);
    const reader = byId("cards.read");
    const persisted = await projectClient.invoke(person, { capability_id: reader.capability_id, provider_id: reader.provider.provider_id }, { subject_id: delivered.subject.id }) as { content: string };
    assert.deepEqual(persisted.content.split("\n").slice(0, 2), [sendTitle, sendBody], "PSD-03 M4: clicking the signed recipient delivers the content to its owner");
  } finally { await browser.close(); }
  const kinds = await home.web.get<{ kinds: Record<string, string>; glyphs: Record<string, string> }>(`/projects/${project.project_id}/api/assistant/surface-kinds`);
  assert.equal(kinds.kinds[SIGNED_SANDBOX_ID], "sandbox_card");
  assert.equal(kinds.glyphs.sandbox_card, "bookmark");

  // 1. placement_relation: all 5 roles projected & live inside sandbox.
  for (const role of PLACEMENT_RELATION_ROLES) {
    assert.ok(views.some(item => item.action.placement_relation?.relation === "card" && item.action.placement_relation.role === role), `sandbox placement_relation ${role}`);
  }
  const relation = async (id: string, args: unknown) => { const view = byId(id); return projectClient.invoke(person, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, args); };
  const subject = { kind: "page", id: "doc-sbx" }, targetCard = { kind: "sandbox_card", id: "card-1" };
  const targetCandidate = async () => {
    const { items } = await relation("attach.candidates", { subject }) as { items: Array<{ subject: { kind: string; id: string }; current: boolean }> };
    return items.find(row => row.subject.kind === targetCard.kind && row.subject.id === targetCard.id);
  };
  assert.deepEqual(await targetCandidate(), { subject: targetCard, current: false });
  assert.deepEqual(await relation("attach.list", { subject }), { targets: [] });
  const bound = await relation("attach.bind", { subject, target: targetCard });
  assert.deepEqual(bound, { targets: [targetCard] });
  assert.deepEqual(await targetCandidate(), { subject: targetCard, current: true });
  assert.deepEqual(await relation("attach.list", { subject }), bound);
  assert.deepEqual(await relation("attach.release", { subject, target: targetCard }), { targets: [] });
  assert.deepEqual(await relation("attach.list", { subject }), { targets: [] });
  assert.deepEqual(await targetCandidate(), { subject: targetCard, current: false });

  // 2. settings_entries: discovered in Workbench sidebar, rendered on /settings/<plugin_id>, writable via /api/settings/plugin-entries/write.
  const navRes = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(project.project_id)}`);
  assert.equal(navRes.status, 200);
  assert.ok((await navRes.text()).includes(`/settings/${SIGNED_SANDBOX_ID}`), "signed sandbox plugin appears in Workbench settings nav");
  const settingUrl = `${home.origin}/settings/${SIGNED_SANDBOX_ID}?project=${encodeURIComponent(project.project_id)}`;
  const settingsBefore = await fetch(settingUrl);
  assert.equal(settingsBefore.status, 200);
  const settingsHtml = await settingsBefore.text();
  assert.match(settingsHtml, /Welcome/);
  // The installed package supplies the optional summary, the platform the source of the value.
  for (const locale of ["zh", "en", "ja"]) {
    const page = await fetch(settingUrl, { headers: { cookie: `molis_work_locale=${locale}` } });
    assert.equal(page.status, 200);
    const { form } = settingsEditor(await page.text());
    const row = form.rows.find(row => row.key === "greeting");
    const { messages } = JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"));
    assert.equal(row?.hint, SANDBOX_SUMMARY, locale);
    assert.ok(row.field);
    assert.equal(form.sources[row.field.source], messages["workbench.scene.project"], locale);
  }
  const settingsReader = byId("settings.read");
  const actual = await projectClient.invoke(person, { capability_id: settingsReader.capability_id, provider_id: settingsReader.provider.provider_id },
    { keys: ["greeting"] }) as { values: { key: string; revision: string }[] };
  const greeting = actual.values.find(entry => entry.key === "greeting");
  assert.ok(greeting);
  const writeReply = await home.web.post<{ values: Array<{ key: string; value: unknown }> }>("/api/settings/plugin-entries/write", {
    ...settingsInstallation(settingsHtml), plugin_id: SIGNED_SANDBOX_ID, project_id: project.project_id,
    key: "greeting", layer: "project", change: { set: "Updated from Workbench" }, expected_revision: greeting.revision, request_id: "sbx-set-1",
  });
  assert.equal(writeReply.values[0]?.value, "Updated from Workbench");
  const settingsAfter = await fetch(`${home.origin}/settings/${SIGNED_SANDBOX_ID}?project=${encodeURIComponent(project.project_id)}`);
  assert.match(await settingsAfter.text(), /Updated from Workbench/);

  // Use the actual card menu route and read back the receiver's persisted content through its own subject reader.
  const menu = "/projects/" + project.project_id + "/api/mainline/receive";
  const targets = await home.web.post<{ targets: Array<{ place: string; title: string }> }>(menu + "/targets", {});
  const destination = targets.targets.find(target => target.title === "Card collection");
  assert.ok(destination);
  const receipt = await home.web.post<{ object: { id: string } }>(menu, { place: destination.place, source: { kind: "sandbox_card", id: "card-1" }, title: "Delivered", text: "Body from the Workbench" });
  const ownerRead = byId("cards.read");
  const delivered = await projectClient.invoke(person, { capability_id: ownerRead.capability_id, provider_id: ownerRead.provider.provider_id }, { subject_id: receipt.object.id }) as { content: string };
  assert.equal(delivered.content, "Body from the Workbench");

  // 3. resume_summary: aggregated by real MolisWorkServer context_resolve.
  const runtimeContext = { runtime_id: "codex", stable_work_context_id: "sbx-standing-ctx", host_declares_stable: true };
  await home.host.ensureWebCatalog(home.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home.home }, catalog => {
    catalog.bindRuntimeContext({ context: runtimeContext, project_id: project.project_id, actor_id: LOCAL_PERSON_ACTOR_ID });
  });
  const resumeView = byId("resume.summary");
  await home.grant("runtime:codex", project.project_id, [{ capability_id: resumeView.capability_id }]);
  const runtimeServer = new MolisWorkServer("runtime", {
    databasePath: project.database_path, projectId: project.project_id, webBaseUrl: home.origin,
  }, { homeDirectory: home.home, runtimeContext }, home.host);
  t.after(() => runtimeServer.close());
  const resolved = JSON.parse(await runtimeServer.callTool("molis_work_v1_context_resolve", {})) as {
    resume: { sections: Array<{ plugin_id: string; focus: { subject: { id: string } } | null }> };
  };
  assert.equal(resolved.resume.sections.find(s => s.plugin_id === SIGNED_SANDBOX_ID)?.focus?.subject.id, "card-1");

  const installed = "/projects/" + project.project_id + "/api/plugin-trust";
  const projectActions = async () => {
    const available: readonly ActionView[] = await projectClient.discover(person);
    return available.filter(item => item.provider.plugin_id === SIGNED_SANDBOX_ID);
  };
  await home.web.post(installed + "/installed/disable", { plugin_id: SIGNED_SANDBOX_ID });
  assert.ok(!(await projectActions()).some(item => item.capability_id === standing("artifact.save")));
  const disabled = (await home.web.get<{ plugins: import("@molis-ai/molis-work-contracts/platform/plugin-trust").ProjectPluginInstalledView[] }>(installed + "/overview")).plugins.find(row => row.plugin_id === SIGNED_SANDBOX_ID)!;
  const { install_id, installation_generation, manifest_digest } = disabled;
  await home.web.post(installed + "/installed/enable", { plugin_id: SIGNED_SANDBOX_ID,
    expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } });
  assert.ok((await projectActions()).some(item => item.capability_id === standing("artifact.save")));

});

// 44C-3 (PSD-03, PSD-04a; BL-b44-psd03-sample-plugin): a third-party package under its own UUID and a plugin studio package under
// its build id (a UUID too, batch 113 W1-c) are each installed from the real entry (the install preview, then the person's confirm), and each opens its own page in
// the workbench frame and answers a call from it, through the same routes a built-in plugin's page uses. Neither id is the Host's.
test("44C-3 PSD-03 PSD-04a a signed third-party package installs from the real entry, opens its page and answers its calls", { ...sandboxTimeout, timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Third-party standing");
  const prefix = "/projects/" + project.project_id, client = f.host.actionClient(project.reference), caller = { ...sandboxPerson(), project_id: project.project_id };
  const publisher = packageAuthor("PSD-04a");
  const ordinary = codeBundle(publisher, (files, manifest) => { withStage(files, manifest); files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT; });
  for (const bundle of [ordinary]) {
    const pluginId = bundle.payload.manifest.plugin_uuid;
    assert.ok(!HOST_PLUGIN_IDS.has(pluginId), `${pluginId} is not a UUID the Host's build ships`);
    const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
    const page = await f.request(prefix + "/plugins/" + pluginId + "?frame=workbench");
    const html = await page.text();
    assert.equal(page.status, 200, `${pluginId}: its page is served, not 404: ${html.slice(0, 200)}`);
    const pageId = /"page_id":"([^"]+)"/u.exec(html)?.[1];
    assert.ok(pageId, `${pluginId}: the page is the package's own installed frame`);
    assert.ok(html.includes('"mode":"code"'), `${pluginId}: the page is the code package's own page`);
    const call = await f.request(prefix + "/api/host/plugin-page-actions", { method: "POST",
      body: { reference: { capability_id: PACKAGE_ACTIONS.list }, input: {} }, headers: { "x-molis-plugin-page": pageId } });
    assert.equal(call.status, 200, `${pluginId}: its page's action call answers, not 404: ${await call.clone().text()}`);
    assert.deepEqual(await call.json(), [], `${pluginId}: the call's answer is the action's result`);
    const views = (await client.discover(caller)).filter(view => view.provider.plugin_id === pluginId);
    assert.ok(views.length > 0, `${pluginId}: its operations are in the project's directory like a built-in plugin's`);
  }
});

/** A signed package with one project-layer setting it keeps in its own storage, and its notes; the same release in every project. */
function partitionSettingsPackage(value = "Hello") {
  const pluginId = "c12e38b9-1e8a-468f-8803-e192fc65db15", key = "greeting", title = "Shared settings";
  const example = { values: [{ key, value, state: "ok", source: "project", revision: "1", layers: { project: value } }] };
  const settings = defineSettingsActions({ scope: "project",
    read: { capability_id: "fixture.settings.read", title: "Read settings", description: "Read the greeting", permissions: ["storage:private"] },
    write: { capability_id: "fixture.settings.write", title: "Save settings", description: "Save the greeting", permissions: ["storage:private"], effect: "local_write" } });
  return codeBundle(packageAuthor("partition-settings"), (files, manifest) => {
    files["locales/en.json"] = JSON.stringify({ format_version: 1, owner: pluginId, locale: "en", messages: { "settings.title": title, "settings.other": "Not a setting label" } });
    files["index.mjs"] = PACKAGE_CODE.replace("return { views: [], actions: [", `const initial = ${JSON.stringify(example)};
    const get = () => JSON.parse(storage.get("setting") ?? JSON.stringify(initial));
    return { views: [], actions: [
      { capability_id: "fixture.settings.read", version: 1, handle: () => get() },
      { capability_id: "fixture.settings.write", version: 1, handle: (_caller, input) => {
        const state = get(), row = state.values[0];
        if (input.expected_revision !== row.revision || input.key !== row.key) throw Error("stale setting");
        row.value = input.change.set; row.layers.project = row.value; row.revision = String(Number(row.revision) + 1);
        storage.set("setting", JSON.stringify(state)); return state;
      } },`);
    Object.assign(manifest, { name: title, actions: [...manifest.actions ?? [], settings.read, settings.write],
      ui: { contributions: [], locales: { default: "en", available: ["en"], text_prefix: "settings" } },
      settings_entries: { entries: [{ key, title: { key: "settings.title" }, layers: ["project"], schema: { type: "string", maxLength: 80 } }],
        read: { capability_id: settings.read.capability_id }, write: { capability_id: settings.write.capability_id } } });
  }, { pluginId });
}

test("a project's settings directory opens and saves its installed form, without offering it in another project", sandboxTimeout, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Has settings"), other = await f.project("No settings");
  const client = f.host.actionClient(project.reference), caller = sandboxPerson(project.project_id);
  const original = "\nA\r\nB\nC";
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: partitionSettingsPackage(original) }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1280, 900);
    await page.command("Page.enable");
    const settings = async (projectId: string, section = "appearance") => {
      const loaded = browser.event("Page.loadEventFired");
      await page.command("Page.navigate", { url: f.origin + "/settings/" + section + "?project=" + projectId });
      await loaded;
      await page.wait("document.querySelector('[data-settings-directory-nav] [data-settings-section]')");
    };
    const pluginId = "c12e38b9-1e8a-468f-8803-e192fc65db15";
    const requests: string[] = [];
    await page.command("Network.enable");
    t.after(browser.on("Network.requestWillBeSent", (event, session) => {
      if (session === page.sessionId) requests.push(new URL((event as { request: { url: string } }).request.url).pathname);
    }));
    const menu = '[data-settings-form-owner="' + pluginId + '"]';
    const frame = await settingsFrame(t, browser, page);
    const input = "document.querySelector('[data-plugin-setting-editor] [name=value]')";
    const open = async () => {
      await settings(project.project_id);
      await page.click(menu);
      await frame.waitFor(input);
      assert.equal(await page.evaluate(input), null, "the editor is only inside the isolated frame");
      return frame.evaluate(input + ".value");
    };
    const save = async () => {
      const saved = await page.evaluate<string>("globalThis.t.text('workbench.settings.plugin-value-saved')");
      await frame.click("[data-plugin-setting-editor] [type=submit]");
      await frame.waitFor("document.querySelector('[data-plugin-setting-editor] output')?.innerText === " + JSON.stringify(saved));
    };
    assert.equal(await open(), "\nA\nB\nC");
    await save();
    const person = await f.host.localPersonContext(project.reference);
    const persisted = await client.invoke(person, { capability_id: "fixture.settings.read" }, { keys: ["greeting"] }) as { values: { value: string }[] };
    assert.equal(persisted.values[0]?.value, original, "saving without editing preserves the original line breaks");
    assert.equal(await open(), "\nA\nB\nC");
    const text = 'Q4 "样例"\n<b>& 50% 「計画」</textarea><a href="https://example.org">link</a>';
    await frame.evaluate(input + ".value = " + JSON.stringify(text));
    await save();
    assert.equal(await open(), text);
    await settings(project.project_id, pluginId);
    await frame.waitFor(input);
    assert.equal(await frame.evaluate(input + ".value"), text, "opening the plugin's address reaches the same project form");
    assert.equal(await frame.evaluate("document.querySelector('[data-plugin-setting-editor] a')"), null);
    assert.equal(await frame.evaluate("(() => { try { return !!parent.document; } catch { return false; } })()"), false);
    assert.ok(requests.includes("/api/settings/plugin-entries/write"));
    assert.deepEqual(requests.filter(path => path.endsWith("/api/host/plugin-pages")), [], "an editor does not activate a plugin page");
    const edited = await client.invoke(person, { capability_id: "fixture.settings.read" }, { keys: ["greeting"] }) as typeof persisted;
    assert.equal(edited.values[0]?.value, text);
    await settings(other.project_id);
    assert.equal(await page.evaluate("Boolean(document.querySelector(" + JSON.stringify(menu) + "))"), false);
  } finally { await browser.close(); }
});

test("a local settings form keeps typed changes across the directory and reports them before leaving", sandboxTimeout, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Draft settings");
  const client = f.host.actionClient(project.reference), caller = sandboxPerson(project.project_id);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: partitionSettingsPackage("Hello") }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const browser = await ChromeHarness.start(f.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    await page.viewport(1280, 900);
    await page.command("Page.enable");
    const frame = await settingsFrame(t, browser, page);
    const pluginId = "c12e38b9-1e8a-468f-8803-e192fc65db15";
    const menu = '[data-settings-form-owner="' + pluginId + '"]';
    const editors = "document.querySelectorAll('[data-settings-editor] iframe[data-plugin-frame]')";
    const appearance = '[data-directory-panel=settings] [data-settings-section=appearance]';
    const field = "[data-plugin-setting-editor] [name=value]";
    const value = `document.querySelector('${field}')?.value`;
    await page.command("Page.navigate", { url: f.origin + "/projects/" + project.project_id + "/?settings=appearance" });
    await page.wait(`document.querySelector('${menu}')?.checkVisibility()`);
    await page.click(menu);
    await frame.waitFor(`${value} === 'Hello'`);
    const opened = await frame.frameId();
    await frame.click(field);
    await page.command("Input.insertText", { text: "保留 <编辑>" });
    const draft = await frame.evaluate<string>(value);
    assert.ok(draft.includes("保留 <编辑>"));
    const flush = () => page.evaluate(`(async () => {
      const transition = globalThis.molisWorkAccountTransition;
      try { return await transition.prepare('reload'); } finally { transition.resume(); }
    })()`);
    assert.equal(await flush(), true);
    await frame.waitFor("!document.body.inert");
    const apply = "[data-plugin-setting-editor] [type=submit]";
    const cancelled = await page.evaluate<string>("globalThis.t.text('common.error.cancelled')");
    let writes = 0;
    await page.command("Network.enable");
    t.after(browser.on("Network.requestWillBeSent", (event, session) => {
      const url = (event as { request: { url: string } }).request.url;
      if (session === page.sessionId && new URL(url).pathname.endsWith("/api/settings/plugin-entries/write")) writes++;
    }));
    // A submit can reach the shell after the form was hidden or an account change started.
    const expectCancelled = async () => {
      assert.equal(await frame.evaluate(`(() => {
        const button = document.querySelector('${apply}');
        button.form.requestSubmit();
        return button.disabled;
      })()`), true);
      await frame.waitFor(`!document.querySelector('${apply}').disabled`);
      assert.equal(await frame.evaluate("document.querySelector('[data-plugin-setting-editor] output').textContent"), cancelled);
      assert.equal(await frame.evaluate(value), draft);
      assert.equal(writes, 0);
    };
    await page.click(appearance);
    await page.wait("document.querySelector('[data-ui-language-options]')?.checkVisibility()");
    await expectCancelled();
    // The WebView may lack state-preserving DOM moves. The draft still belongs to this frame.
    await page.evaluate("delete Element.prototype.moveBefore");
    await page.click("[data-cover-close]");
    await page.wait("document.body.dataset.desktopSurface !== 'settings'");
    await page.click("[data-bar-you]");
    await page.click("#mw-account-menu [data-directory-open=settings]");
    await page.wait(`document.querySelector('${menu}')?.checkVisibility()`);
    await page.click(menu);
    await frame.waitFor(value);
    assert.equal(await frame.frameId(), opened);
    assert.equal(await frame.evaluate(value), draft, "closing and reopening settings retains unsaved input");
    await page.evaluate("globalThis.molisWorkAccountTransition.prepare('reload')");
    try { await expectCancelled(); }
    finally { await page.evaluate("globalThis.molisWorkAccountTransition.resume()"); }
    await frame.waitFor("!document.body.inert");
    await page.click(appearance);
    await page.wait("document.querySelector('[data-ui-language-options]')?.checkVisibility()");
    const language = await page.evaluate<string>("document.documentElement.lang");
    await page.click('[data-ui-language-options] a[data-ui-language="' + (language === "en" ? "ja" : "en") + '"]');
    await page.click("dialog[data-page-dialog=confirm][open] button[type=button]");
    assert.equal(await page.evaluate("document.documentElement.lang"), language);
    await page.wait("!globalThis.molisWorkAccountTransition.preparing");
    await page.click(menu);
    await frame.waitFor(value);
    assert.equal(await frame.frameId(), opened);
    assert.equal(await frame.evaluate(value), draft);
    const side = "document.querySelector('[data-side-panel]').hidden";
    // The shortcut toggles existing blocks. An empty side has nothing to show.
    await page.click("[data-side-tool=discussion]");
    await page.wait("!" + side);
    await frame.click(field);
    await frame.waitFor(`document.activeElement.matches('${field}')`);
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "\\", code: "Backslash", modifiers: process.platform === "darwin" ? 4 : 2 });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "\\", code: "Backslash" });
    await page.wait(side);
    const press = async (key: "Escape" | "Tab") => {
      for (const type of ["keyDown", "keyUp"]) {
        await page.command("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "Tab" ? 9 : 27 });
      }
    };
    let post = Promise.withResolvers<string>();
    const stop = browser.on("Fetch.requestPaused", event => post.resolve(String(event.requestId)));
    await page.command("Fetch.enable", { patterns: [{ urlPattern: "*/api/settings/plugin-entries/write" }] });
    try {
      await frame.click(apply);
      const requestId = await post.promise;
      await frame.waitFor(`document.querySelector('${apply}').disabled`);
      await press("Escape");
      assert.equal(await page.evaluate("document.body.dataset.desktopSurface"), "settings");
      const failure = { error: "Reconnect before saving", code: "fixture.offline", recovery: "reconnect",
        call_id: "a3bb70df-d8df-48a4-8243-7b431fd529cb" };
      await page.command("Fetch.fulfillRequest", { requestId, responseCode: 503,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(failure)).toString("base64") });
      const link = "document.querySelector('[data-plugin-setting-editor] output a[data-molis-failure-step=reconnect]')";
      await frame.waitFor(`${link}?.checkVisibility()`);
      assert.equal(await frame.evaluate(link + ".getAttribute('href')"), "/settings/connections");
      assert.equal(await frame.evaluate(link + ".innerText"), await page.evaluate("globalThis.t.text('common.recovery.reconnect')"));
      assert.equal(await frame.evaluate(value), draft);
      post = Promise.withResolvers<string>();
      await frame.click(apply);
      const retry = await post.promise;
      const leaving = page.evaluate(`(async () => {
        const transition = globalThis.molisWorkAccountTransition;
        try { return await transition.prepare("quit"); } finally { transition.resume(); }
      })()`);
      await frame.waitFor("document.body.inert");
      await page.command("Fetch.continueRequest", { requestId: retry });
      assert.equal(await leaving, false, "the saved field no longer needs an unsaved-text prompt");
      await frame.waitFor("!document.body.inert");
    } finally {
      stop();
      await page.command("Fetch.disable");
    }
    const saved = await page.evaluate<string>("globalThis.t.text('workbench.settings.plugin-value-saved')");
    await frame.waitFor("document.querySelector('[data-plugin-setting-editor] output')?.innerText === " + JSON.stringify(saved));
    assert.equal(writes, 2, "only the failed save and the person's retry reached the write route");
    assert.equal(await flush(), false);
    await frame.click(field);
    await press("Escape");
    await press("Tab");
    await frame.waitFor('document.activeElement.matches("[type=submit]")');
    await press("Escape");
    await page.wait("document.body.dataset.desktopSurface !== 'settings'");
    await page.wait('document.activeElement.matches(".tab-item-trigger[aria-selected=true]") && document.activeElement.checkVisibility()');
    await page.click("[data-bar-you]");
    await page.click("#mw-account-menu [data-directory-open=settings]");
    await page.wait(`document.querySelector('${menu}')?.checkVisibility()`);
    await page.click(menu);
    await frame.waitFor(`${value} === ${JSON.stringify(draft)}`);
    await page.click(appearance);
    await page.wait("document.querySelector('[data-ui-language-options]')?.checkVisibility()");
    assert.equal(await page.evaluate(editors + ".length"), 1);
    assert.equal(await page.evaluate(editors + "[0].checkVisibility()"), false);
    const disabled = await f.request("/projects/" + project.project_id + "/api/plugin-trust/installed/disable",
      { method: "POST", body: { plugin_id: pluginId } });
    assert.equal(disabled.status, 200);
    await page.wait(`!document.querySelector('${menu}') && ${editors}.length === 0`);
  } finally { await browser.close(); }
});

// 44C-01/02 PSD-04 (batch 109-3): two publishers can no longer hold the same plugin id side by side (one installation per plugin in a Home), so
// what the same-id case proved, settings that one place writes never showing in another, now holds between partitions: one installation runs
// in two projects, and each project's settings page reads and writes that project's own values, with its own revision, across a restart.
test("44C-01/02 PSD-04 one installation's settings and data stay with each partition it runs in", { ...sandboxTimeout, timeout: 180_000 }, async t => {
  let f = await serveHomeRuntime(t);
  const projects = [await f.project("Settings in A"), await f.project("Settings in B")], pluginId = "c12e38b9-1e8a-468f-8803-e192fc65db15", bundle = partitionSettingsPackage();
  for (const project of projects) {
    const client = f.host.actionClient(project.reference), caller = sandboxPerson(project.project_id);
    const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
    await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  }
  const page = async (index: number) => {
    const query = "?project=" + encodeURIComponent(projects[index]!.project_id);
    const nav = await (await f.request("/settings/appearance" + query)).text();
    const path = nav.match(new RegExp(`/settings/${pluginId}[^"?#\\s]*`, "u"))?.[0];
    assert.ok(path, "the project's settings list the package");
    const response = await f.request(path + query);
    assert.equal(response.status, 200);
    return response.text();
  };
  const write = async (index: number, value: string, revision: string) => {
    const identity = settingsInstallation(await page(index));
    return f.request("/api/settings/plugin-entries/write", { method: "POST", body: { ...identity, plugin_id: pluginId, project_id: projects[index]!.project_id,
      key: "greeting", layer: "project", change: { set: value }, expected_revision: revision, request_id: value } });
  };
  const [a, b] = [settingsInstallation(await page(0)), settingsInstallation(await page(1))];
  assert.equal(a.plugin_install_id, b.plugin_install_id, "one installation for both projects");
  assert.equal((await write(0, "written-in-a", "1")).status, 200);
  assert.doesNotMatch(await page(1), /written-in-a/u, "a value written in A is not B's");
  assert.equal((await write(1, "written-in-b", "1")).status, 200, "B's setting still has its own first revision");
  assert.match(await page(0), /written-in-a/u); assert.doesNotMatch(await page(0), /written-in-b/u);
  assert.match(await page(1), /written-in-b/u);
  assert.notEqual((await write(1, "stale-in-b", "1")).status, 200, "a write naming an old revision is refused in B");
  // The installation's own data is the partition's as well.
  const notes = async (index: number, add?: string) => {
    const project = projects[index]!, client = f.host.actionClient(project.reference), owner = await f.host.localPersonContext(project.reference);
    const views = (await client.discover(owner)).filter(view => view.provider.plugin_id === pluginId);
    const call = (operation: string, input: unknown) => { const view = views.find(row => row.capability_id === "fixture." + operation); assert.ok(view, operation);
      return client.invoke(owner, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, input); };
    if (add) await call("notes.add", { text: add });
    return (await call("notes.list", {}) as { text: string }[]).map(row => row.text);
  };
  assert.deepEqual(await notes(0, "only-in-a"), ["only-in-a"]);
  assert.deepEqual(await notes(1), [], "B does not read A's notes");
  const home = f.home;
  await f.host.close();
  f = await serveHomeRuntime(t, { homeDirectory: home });
  try {
    assert.match(await page(0), /written-in-a/u);
    assert.match(await page(1), /written-in-b/u);
    assert.doesNotMatch(await page(1), /written-in-a/u);
    assert.deepEqual(await notes(1), []);
    assert.deepEqual(await notes(0), ["only-in-a"]);
  } finally { await f.host.close(); }
});

test("a scene opened first after restart shows the installed setting's name and result only in its project", sandboxTimeout, async t => {
  const setup = await serveHomeRuntime(t), project = await setup.project("Writing"), other = await setup.project("Other");
  const client = setup.host.actionClient(project.reference), caller = sandboxPerson(project.project_id);
  const install = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle: partitionSettingsPackage() }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: install.preview_id, consent: true });

  const person = await setup.host.localPersonContext(project.reference), user = bindActionClient(client, () => person);
  const title = { literal: "Start writing" };
  const { draft } = await user.invoke(blueprintActions.draftSave, { expected_revision: null, blueprint: {
    title, purpose: { audience: title, work: title, inputs: title, outputs: title, first_result: title },
    parts: [{ part_id: "welcome", layer: "project", required: true, proposal: { kind: "setting", key: "greeting", value: "Welcome" } },
      { part_id: "note", layer: "project", required: false, proposal: { kind: "content", type: "notes.outline.v1", body: {} } }],
    steps: [{ step_id: "start", title, part_ids: ["welcome", "note"] }],
    example_task: { title, input: title, step_ids: ["start"], result: { part_id: "note", location: title } },
  } });
  const part_ids = ["welcome"];
  const preview = await user.invoke(blueprintActions.preview, { source: draft.source, target: { kind: "current_project" }, part_ids });
  const result = await user.invoke(blueprintActions.apply, { preview_id: preview.preview_id, part_ids, request_id: "welcome" });
  assert.equal(result.steps[0]?.state, "applied");
  await setup.host.close();

  const home = await serveHomeRuntime(t, { homeDirectory: setup.home });
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser, "dedicated test browser");
  try {
    const page = await browser.page();
    const scene = (id: string) => "/projects/" + id + "/onboarding?scene=";
    await page.command("Page.navigate", { url: home.origin + scene(project.project_id) + "&adoption=" + result.adoption_id });
    await page.wait("document.querySelector('[data-scene-main] summary')");
    const [summary, state] = await page.evaluate<[string, string]>(
      "[document.querySelector('[data-scene-main] summary').textContent, globalThis.t.text('workbench.scene.applied')]");
    assert.ok(summary.includes("Shared settings") && summary.includes(state), summary);
    assert.equal(await page.evaluate("document.querySelector('[data-ui-page-text]').textContent.includes('settings.other')"), false, "only setting labels travel");
    const outside = await home.request(scene(other.project_id));
    assert.equal(outside.status, 200);
    assert.ok(!(await outside.text()).includes("settings.title"), "another project does not get the package's words");

    const plugin = preview.parts[0]?.title;
    assert.ok(plugin && "owner" in plugin);
    await home.web.post("/projects/" + project.project_id + "/api/plugin-trust/installed/disable", { plugin_id: plugin.owner });
    const disabled = await browser.page();
    await disabled.command("Page.navigate", { url: home.origin + scene(project.project_id) + "&adoption=" + result.adoption_id });
    await disabled.wait("document.querySelector('[data-scene-main] summary')");
    assert.ok(await disabled.evaluate(`document.querySelector('[data-scene-main] summary').textContent
      .includes(globalThis.t.text('workbench.scene.position', { n: 1, total: 1 }))`), "an unavailable owner is identified by position");
    await disabled.evaluate(`[...document.querySelectorAll('[data-scene-aside] button')]
      .find(button => button.textContent === globalThis.t.text('workbench.scene.revert')).click()`);
    await disabled.wait(`document.querySelector('[data-scene-main] summary')?.textContent.includes(globalThis.t.text('workbench.scene.skipped'))`);
    assert.ok(await disabled.evaluate(`document.querySelector('[data-scene-main] summary').textContent
      .includes(globalThis.t.text('workbench.scene.position', { n: 1, total: 1 }))`), "the skipped undo still identifies the original setting");
  } finally { await browser.close(); }
});

test("P2-09: cold (unstarted) installed external plugin resolves localized name_text in artifactProducerSources and onboardingTakers and survives a damaged package", sandboxTimeout, async t => {
  const setup = await serveHomeRuntime(t);
  const project = await setup.project("Cold Localization");
  const pluginId = "f7868702-9a1e-44d4-9b7a-8db3ef537f60";
  const rawName = "Raw Cold External Name";
  const localizedNames = { en: "Cold English Name", zh: "冷态外装中文名", ja: "コールド日本語名" } as const;
  const previewAction = defineArtifactPreviewAction("coldext.artifact.preview", "Cold Note", ["artifact:read"]);
  const bundle = codeBundle(packageAuthor("cold-i18n"), (files, manifest) => {
    for (const [locale, label] of Object.entries(localizedNames)) {
      files[`locales/${locale}.json`] = JSON.stringify({
        format_version: 1,
        owner: pluginId,
        locale,
        messages: { "coldext.name": label },
      });
    }
    files[PLUGIN_PACKAGE_FILES.entry] = PACKAGE_CODE.replace(
      "return { views: [], actions: [",
      `return { views: [], actions: [
      { capability_id: "coldext.artifact.preview", version: 1, handle: (_caller, input) => ({
        subject: { kind: "artifact", id: input.artifact.version_uuid },
        revision: String(input.artifact.version),
        title: input.artifact.title,
        media_type: "text/plain",
        encoding: "utf8",
        data: "preview",
        truncated: false,
      }) },`,
    );
    manifest.name = rawName;
    manifest.name_text = { key: "coldext.name" };
    manifest.permissions = [
      ...manifest.permissions,
      { permission: "artifact:read", reason: "Preview cold notes" },
    ];
    manifest.ui = { contributions: [], locales: { default: "en", available: ["en", "zh", "ja"], text_prefix: "coldext" } };
    manifest.artifacts = {
      produces: [{ artifact_type_id: "a690be89-023c-4f2d-9f40-6789abc01234", schema_version: 1, title: "Cold Note", preview: { capability_id: previewAction.capability_id } }],
      consumes: [],
    };
    manifest.actions = [
      ...(manifest.actions ?? []).map(def => def.capability_id !== PACKAGE_ACTIONS.add ? def : {
        ...def,
        action: {
          ...def.action,
          audiences: ["user"] as const,
          subject_kinds: ["note"],
          input_schema: ONBOARDING_DOCUMENTS_INPUT_SCHEMA,
          output_schema: ONBOARDING_DOCUMENTS_RESULT_SCHEMA,
          intake: { intake_id: "coldext.documents", item_kind: "note", accepts: [{ kind: "documents" as const }] },
        },
      } as NonNullable<PluginManifest["actions"]>[number]),
      previewAction as NonNullable<PluginManifest["actions"]>[number],
    ];
  }, { pluginId, name: rawName });

  const client = setup.host.actionClient(project.reference);
  const caller = sandboxPerson(project.project_id);
  const install = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: install.preview_id, consent: true });

  // Close the Host so no running PluginManifestView exists and the installed package is completely cold on disk.
  const homeDir = setup.home;
  await setup.host.close();

  for (const [locale, expectedName] of Object.entries(localizedNames)) {
    const producer = runWithLocale(locale, () => artifactProducerSources(project.project_id, homeDir).find(row => row.plugin_id === pluginId));
    assert.ok(producer, `${locale}: cold external plugin appears in artifactProducerSources`);
    assert.equal(producer.name, expectedName, `${locale}: artifactProducerSources resolves cold name_text`);

    const taker = runWithLocale(locale, () => onboardingTakers("documents", { id: project.project_id, home: homeDir }).find(row => row.plugin_id === pluginId));
    assert.ok(taker, `${locale}: cold external plugin appears in onboardingTakers`);
    assert.equal(taker.name, expectedName, `${locale}: onboardingTakers resolves cold name_text`);
  }

  // Corrupt the stored bundle file on disk: cold lookup must gracefully fall back to raw manifest.name without throwing.
  const packageRoot = join(homeDir, "plugin-packages", pluginId);
  const digests = await readdir(packageRoot);
  assert.ok(digests.length > 0);
  const bundleFile = join(packageRoot, digests[0]!, "bundle.json");
  await rm(bundleFile, { force: true });
  await writeFile(bundleFile, "{corrupted-json", { mode: 0o600 });
  const fallbackProducer = runWithLocale("zh", () => artifactProducerSources(project.project_id, homeDir).find(row => row.plugin_id === pluginId));
  const fallbackTaker = runWithLocale("zh", () => onboardingTakers("documents", { id: project.project_id, home: homeDir }).find(row => row.plugin_id === pluginId));
  assert.equal(fallbackProducer?.name, rawName, "damaged package falls back to manifest.name in artifactProducerSources");
  assert.equal(fallbackTaker?.name, rawName, "damaged package falls back to manifest.name in onboardingTakers");
});
