import assert from "node:assert/strict";
import test from "node:test";
import { readKeptPackage } from "@molis-ai/molis-work-app-local-host";
import { ActionError, bindActionClient, defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { surfaceCompositionActions, type SurfaceRequest } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, packageAuthor, packageFiles, payloadOf, type PackageFiles } from "./fixtures/code-package.js";
import { caller as visitor, installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

// S-sandbox-presentation: an installed code package declares the platform's fixed read protocols in its Manifest like any plugin, and
// `parsePluginManifest` holds every one of them to the platform's shape; the same package installs, composes and keeps corrections.

// The person holds the permission the package's own add action declares, so its primary action is offered to them.
const caller = { ...visitor, permissions: ["storage:private"] };
const subject = { kind: "note", id: "note-1" };
const contextResult = { subject, revision: "r1", title: "First note", content: "Private contents", truncated: false, next_cursor: null };
const valuesInput = { subjects: [subject], fields: ["title"] };
const valuesResult = { items: [{ subject, revision: "r1", state: "ok", values: { title: "First note" } }] };
const overviewResult = { summary: { literal: "One note" }, items: [subject], next_cursor: null, start: [] };
const READS = { context: "fixture.notes.context", values: "fixture.notes.values", overview: "fixture.notes.overview" } as const;

/** The fixture's Manifest with its add action marked external, the three fixed read protocols and a presentation over them. */
function presentationManifest(manifest: PluginManifest): PluginManifest {
  // The context protocol leaves the cost to the plugin: this one says its read costs nothing, as the other two protocols must.
  const context = defineSubjectContextAction(READS.context, "note", "Context", []);
  const read = { ...context, action: { ...context.action, execution: { cost: "none" as const } } };
  const values = definePresentationValuesAction(READS.values, ["note"], "Values", []);
  const overview = definePresentationOverviewAction(READS.overview, "Overview", []);
  const own = (manifest.actions ?? []).map(definition => definition.capability_id === PACKAGE_ACTIONS.add
    ? { ...definition, action: { ...definition.action, external: true as const } } : definition);
  return { ...manifest, actions: [...own, read, values, overview],
    presentation: { objects: [{ kind: "note", fields: [{ key: "title", role: "title" }], forms: { chip: { fields: ["title"] }, card: { fields: ["title"] } },
      actions: [{ ref: PACKAGE_ACTIONS.add, primary: true }] }], overview: { capability_id: READS.overview } } } as PluginManifest;
}

const code = `const LIST = ${JSON.stringify(PACKAGE_ACTIONS.list)}, ADD = ${JSON.stringify(PACKAGE_ACTIONS.add)};
const READS = ${JSON.stringify(READS)};
export default {
  start() {
    return { views: [], actions: [
      { capability_id: LIST, handle: () => [] },
      { capability_id: ADD, handle: () => true },
      { capability_id: READS.context, handle: () => (${JSON.stringify(contextResult)}) },
      { capability_id: READS.overview, handle: () => (${JSON.stringify(overviewResult)}) },
      { capability_id: READS.values, handle: (_caller, input) => {
        const values = input.fields.includes("title") ? { title: "First note" } : {};
        return { items: input.subjects.map(subject => subject.id === "note-1"
          ? { subject, revision: "r1", state: "ok", values } : { subject, revision: "r1", state: "deleted" }) };
      } },
    ] };
  },
};\n`;

function presentationPackage(publisher = packageAuthor()) {
  const built = packageFiles(publisher.label, (files: PackageFiles, manifest) => {
    files["index.mjs"] = code;
    return presentationManifest(manifest);
  });
  const signed = { payload: payloadOf(built.manifest, built.files) };
  return { ...built, publisher, bundle: parsePluginPackage(signed) };
}

// The refusal's message is one developer diagnostic; which declaration is wrong is data: the bounded `details.problems` list the package preview shows.
const refusedDeclaration = (pattern: RegExp) => (error: unknown) =>
  error instanceof ActionError && error.code === "plugin.declaration_invalid" && error.message === "Invalid manifest"
    && (error.details?.problems as Array<{ reason: string }> | undefined)?.some(problem => pattern.test(problem.reason)) === true;

test("SCS-15 a code package action's external flag survives package validation and Host reading, and anything but true is refused", () => {
  const { bundle, manifest, files } = presentationPackage();
  const kept = readKeptPackage(bundle.payload);
  assert.equal(kept.manifest.actions?.find(action => action.capability_id === PACKAGE_ACTIONS.add)?.action.external, true);
  assert.equal(kept.manifest.actions?.find(action => action.capability_id === PACKAGE_ACTIONS.list)?.action.external, undefined);
  // What the type forbids, written by hand into a copy: the Host reads whatever bytes the package carries.
  for (const external of [false, "true", 1, null]) {
    const invalid = structuredClone(manifest);
    Object.assign(invalid.actions!.find(definition => definition.capability_id === PACKAGE_ACTIONS.add)!.action, { external });
    assert.throws(() => readKeptPackage(payloadOf(invalid, files)), (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid", `external: ${JSON.stringify(external)}`);
  }
});

test("SCS-11 the fixed presentation protocol refuses a values action that writes, goes out, calls a model, costs or changes its schema", () => {
  const { manifest, files } = presentationPackage();
  assert.deepEqual(readKeptPackage(payloadOf(manifest, files)).manifest.presentation, manifest.presentation);
  type Metadata = NonNullable<typeof manifest.actions>[number]["action"];
  const check = (label: string, change: (action: Metadata) => Metadata) => {
    const altered = { ...manifest, actions: manifest.actions!.map(definition => definition.capability_id === READS.values ? { ...definition, action: change(definition.action) } : definition) };
    assert.throws(() => readKeptPackage(payloadOf(altered, files)), refusedDeclaration(/definePresentationValuesAction/u), label);
  };
  check("a write", action => ({ ...action, effect: "local_write" }));
  check("outward", action => ({ ...action, external: true }));
  check("a model", action => ({ ...action, permissions: ["model:invoke"] }));
  check("a cost", action => ({ ...action, execution: { cost: "unknown" } }));
  // An output that may carry more fields is not a wider grant (decision 70 D-03 drops the additionalProperties: false lock): it still reads.
  const wider = { ...manifest, actions: manifest.actions!.map(definition => definition.capability_id === READS.values ? { ...definition, action: { ...definition.action, output_schema: { ...definition.action.output_schema, additionalProperties: true } } } : definition) };
  assert.doesNotThrow(() => readKeptPackage(payloadOf(wider, files)), "a values action whose output may carry more fields still reads");
});

test("SCS-11 one installed code package installs, answers its fixed read protocols, then composes and keeps corrections across Host restart", sandboxTimeout, async t => {
  const { bundle, manifest } = presentationPackage();
  assert.deepEqual(readKeptPackage(bundle.payload).manifest.presentation, manifest.presentation);
  const host = await installedPackageHost();
  t.after(() => host.close());
  await host.install(bundle);
  const [installation] = await host.plugins();
  assert.ok(installation);
  const request: SurfaceRequest = { slot: { kind: "conversation" }, subjects: [subject], delivery_subjects: [subject] };
  const actions = () => bindActionClient(host.client, () => caller);
  const verifyInstalledActions = async () => {
    const directory = await host.client.discover(caller);
    const action = (capabilityId: string) => {
      const view = directory.find(view => view.provider.plugin_id === PACKAGE_PLUGIN_ID && view.capability_id === capabilityId);
      assert.ok(view?.availability.available, capabilityId + " must be discoverable and available");
      assert.equal(view.provider.provider_id, PACKAGE_PLUGIN_ID);
      assert.equal(view.provider.plugin_install_id, installation.install_id);
      return view;
    };
    for (const [capabilityId, input, output] of [
      [READS.context, { subject_id: subject.id }, contextResult],
      [READS.values, valuesInput, valuesResult],
      [READS.overview, {}, overviewResult],
    ] as const) {
      const view = action(capabilityId);
      assert.equal(view.action.execution?.cost, "none");
      const ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
      assert.deepEqual(await host.client.invoke(caller, ref, input), output);
    }
    const add = action(PACKAGE_ACTIONS.add);
    assert.equal(add.action.external, true);
    return { ref: add.capability_id, provider_id: add.provider.provider_id, primary: true, consequence: ["external"] };
  };
  const add = await verifyInstalledActions();
  const before = await actions().invoke(surfaceCompositionActions.compose, request);
  const [shown] = before.groups[0]!.items;
  assert.deepEqual({ subject: shown?.subject, owner: shown?.owner_plugin_id, form: shown?.form, state: shown?.state, fields: shown?.fields },
    { subject, owner: PACKAGE_PLUGIN_ID, form: "card", state: "ok", fields: [{ key: "title", role: "title" }] });
  assert.deepEqual(shown!.actions.find(item => item.primary), add);
  assert.doesNotMatch(JSON.stringify(before), /First note|Private contents/u);
  const corrected = await actions().invoke(surfaceCompositionActions.correct, { slot: request.slot, subject, correction: "form", form: "chip", expected_revision: before.corrections_revision });
  assert.notEqual(corrected.corrections_revision, before.corrections_revision);
  const after = await actions().invoke(surfaceCompositionActions.compose, request);
  assert.equal(after.groups[0]!.items[0]?.form, "chip");
  assert.equal(after.corrections_revision, corrected.corrections_revision);
  await host.reopen();
  assert.deepEqual(await host.plugins(), [installation]);
  assert.deepEqual(await verifyInstalledActions(), add);
  assert.deepEqual(await actions().invoke(surfaceCompositionActions.compose, request), after);
});
