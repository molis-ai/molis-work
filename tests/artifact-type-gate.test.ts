import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { isArtifactCompareAction, isArtifactContinueAction, isArtifactPinAction, isArtifactPreviewAction, intakeMaterial } from "@molis-ai/molis-work-contracts/platform/actions";
import { IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { HOST_ARTIFACT_PRODUCERS, artifactContinuers, artifactProducerSources, artifactTypeDeclarations, continuerReadsFile, copyOutTypes, declaredArtifactTypes, type ArtifactProducerSource } from "@molis-ai/molis-work-app-local-host/testing";
import { defineArtifactContinueAction, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PAGES_PLUGIN_ID, pagesManifest } from "@molis-ai/molis-work-plugin-pages";

/** Who declares 成果 types: the built-in Manifests, and the Host's own producers (Characters since CHR-1). */
const PRODUCERS = [...PAGE_REGISTRATIONS.map(entry => ({ plugin_id: entry.manifest.plugin_uuid, produces: entry.manifest.artifacts.produces, actions: entry.manifest.actions ?? [] })),
  ...HOST_ARTIFACT_PRODUCERS];

// specs/artifact-positioning A4/A7: every type a plugin pins into the 成果库 names itself and has a preview from its owner,
// so nothing in the 成果库 is a version nobody can read.
test("every 成果 type a built-in plugin or the Host produces declares its display name and an owner preview action", () => {
  const problems: string[] = [];
  for (const producer of PRODUCERS) for (const type of producer.produces) {
    const where = `${producer.plugin_id} ${type.artifact_type_id}`;
    if (!type.title?.trim()) problems.push(`${where}: no title`);
    if (!type.preview) { problems.push(`${where}: no preview`); continue; }
    const action = producer.actions.find(item => item.capability_id === type.preview!.capability_id);
    if (!action) problems.push(`${where}: preview ${type.preview.capability_id} is not one of the plugin's actions`);
    else if (!isArtifactPreviewAction(action.action)) problems.push(`${where}: ${type.preview.capability_id} is not a preview action`);
    // A type that can be pinned on the spot (A5) names a pin action of its own plugin, for exactly one kind of work object.
    if (!type.pin) continue;
    // ...and says whether a pinned version still matches its object (A4b), so the 成果库 can tell 「原文已改」.
    const compare = type.compare ? producer.actions.find(item => item.capability_id === type.compare!.capability_id) : undefined;
    if (!compare || !isArtifactCompareAction(compare.action)) problems.push(`${where}: pinned on the spot but no compare action`);
    const pin = producer.actions.find(item => item.capability_id === type.pin!.capability_id);
    if (!pin) problems.push(`${where}: pin ${type.pin.capability_id} is not one of the plugin's actions`);
    else if (!isArtifactPinAction(pin.action) || pin.action.subject_kinds.length !== 1) problems.push(`${where}: ${type.pin.capability_id} is not a pin action for one kind`);
  }
  assert.deepEqual(problems, []);
});

test("each kind of work object has at most one owner that pins it, and every pin action is declared on a type", () => {
  const pinners = new Map<string, string[]>(), undeclared: string[] = [];
  for (const producer of PRODUCERS) for (const action of producer.actions) {
    if (!isArtifactPinAction(action.action)) continue;
    for (const kind of action.action.subject_kinds) pinners.set(kind, [...pinners.get(kind) ?? [], action.capability_id]);
    if (!producer.produces.some(type => type.pin?.capability_id === action.capability_id)) undeclared.push(action.capability_id);
  }
  assert.deepEqual([...pinners].filter(([, actions]) => actions.length > 1), []);
  assert.deepEqual(undeclared, []);
  assert.deepEqual([...pinners.keys()].sort(), [
    "brief", "cognia_domain", "cognia_material", "cognia_source", "dataset", "feed_rule", "form", "generated_image", "goal",
    "image_job", "jelly_item", "lingguang_spark", "pages_document", "presentation", "risk", "source", "todo_item", "workflow",
  ]);
});

test("a 成果 type has exactly one owner", () => {
  const owners = new Map<string, string[]>();
  for (const producer of PRODUCERS) for (const type of producer.produces) {
    owners.set(type.artifact_type_id, [...owners.get(type.artifact_type_id) ?? [], producer.plugin_id]);
  }
  assert.deepEqual([...owners].filter(([, plugins]) => plugins.length > 1), []);
  assert.equal(artifactTypeDeclarations().size, owners.size, "every produced type is declared");
  // A Goal's embeds name the types it can show; a Host producer's type (a published Character) is one of them.
  assert.deepEqual(new Set(declaredArtifactTypes().map(type => type.artifact_type_id)), new Set(owners.keys()), "Goal embeds know every produced type");
});

/**
 * 「从这一版继续」 (A4b): every type people can keep in the 成果库 can be continued somewhere, except records that are not
 * work to carry on — kept here by name, with why, so a new type cannot slip through.
 */
const NO_CONTINUE: Record<string, string> = {
  "io.molis.work.feed.capture": "捕获的消息是收到的内容记录，不是可以接着编辑的工作",
  "coding.report.v1": "执行报告是一次运行的记录；接着做是在 Coding 里新开任务，不从报告编辑",
};
test("every visible 成果 type can be continued from, by a plugin that declares a continue action, or is a named exception", () => {
  const continued = new Set<string>(), problems: string[] = [];
  // Batch 44 (contract-design §2.3): 「从这一版继续」 is the continue action's own intake, which names the types it continues from.
  for (const entry of PAGE_REGISTRATIONS) for (const action of entry.manifest.actions ?? []) {
    const material = intakeMaterial(action.action.intake, "artifact");
    if (!material) continue;
    const declared = new Set([...entry.manifest.artifacts.produces, ...entry.manifest.artifacts.consumes].map(type => type.artifact_type_id));
    for (const type of material.artifact_types) {
      if (!isArtifactContinueAction(action.action)) problems.push(`${entry.manifest.plugin_uuid} ${type.artifact_type_id}: ${action.capability_id} is not a continue action`);
      else if (!declared.has(type.artifact_type_id)) problems.push(`${entry.manifest.plugin_uuid} ${type.artifact_type_id}: ${action.capability_id} continues a type its Manifest does not declare`);
      else continued.add(type.artifact_type_id);
    }
  }
  const declaredTypeIds = new Set([...artifactTypeDeclarations().values()].map(item => item.artifact_type_id));
  for (const type of declaredTypeIds) if (!continued.has(type) && !NO_CONTINUE[type]) problems.push(`${type}: nothing continues from it`);
  for (const type of Object.keys(NO_CONTINUE)) if (continued.has(type) || !declaredTypeIds.has(type)) problems.push(`${type}: stale exception`);
  assert.deepEqual(problems, []);
});

test("P-07 Shelf gets only the types their producers mark copy_out, and only the marker's own versions of them", () => {
  const source = (plugin_id: string, report: boolean, item: boolean): ArtifactProducerSource => ({ plugin_id, name: plugin_id, surface: plugin_id, actions: [],
    artifacts: { produces: [{ artifact_type_id: `${plugin_id}.report.v1`, schema_version: 1, ...(report ? { copy_out: true as const } : {}) }], consumes: [] },
    process_items: { produces: [{ artifact_type_id: "shared.item.v1", schema_version: 1, ...(item ? { copy_out: true as const } : {}) }], consumes: [] } });
  const marked = source("fbfbabc8-f808-4aa8-972b-0f8dc1dcc1e7", true, true), unmarked = source("f31b9ffe-509c-4866-8ca7-eef95dbfc11d", false, false);
  const copy = copyOutTypes([marked, unmarked]);
  assert.deepEqual(copy.artifacts, [{ artifact_type_id: `${marked.plugin_id}.report.v1`, schema_version: 1 }], "an unmarked type is not given");
  assert.deepEqual(copy.process_items, [{ artifact_type_id: "shared.item.v1", schema_version: 1 }]);
  assert.equal(copy.allows({ artifact_type_id: "shared.item.v1", producer_plugin_id: "fbfbabc8-f808-4aa8-972b-0f8dc1dcc1e7" }), true);
  // A process item type may have several producers (BL-375): one producer's mark does not take another's items out of the project.
  assert.equal(copy.allows({ artifact_type_id: "shared.item.v1", producer_plugin_id: "f31b9ffe-509c-4866-8ca7-eef95dbfc11d" }), false);
  // A producer no longer in effect is not among the sources (`artifactProducerSources`), so nothing of its is given.
  const gone = copyOutTypes([unmarked]);
  assert.deepEqual([gone.artifacts, gone.process_items], [[], []]);
  assert.equal(gone.allows({ artifact_type_id: "shared.item.v1", producer_plugin_id: "fbfbabc8-f808-4aa8-972b-0f8dc1dcc1e7" }), false);
  // As built: Coding marks its report and its change set, and nothing else of any producer is marked.
  const shipped = copyOutTypes();
  assert.deepEqual([...shipped.artifacts, ...shipped.process_items].map(type => type.artifact_type_id).sort(), ["coding.report.v1", "workspace.run-changeset.v1"]);
});

// RAC-2810 / ac-artifacts A3 / PG-079 / RAC-418: the continue action's intake `file` says which imported files a plugin can read.
const OLD_CONTINUE_FILE_PATTERN = /\.(?:md|markdown|txt|html?|csv|docx|zip)$/iu;
const oldContinuerReads = (file: { filename: string; stored?: unknown; text?: string }) => file.stored ? Boolean(file.text?.trim()) : OLD_CONTINUE_FILE_PATTERN.test(file.filename);
const importedDocumentType = (schema_version: number) => ({ artifact_type_id: IMPORTED_DOCUMENT_TYPE, schema_version });
const pagesContinuer = () => artifactContinuers(importedDocumentType(1)).find(item => item.plugin_id === PAGES_PLUGIN_ID)!;

test("RAC-418: Pages' continue list is the same, extension by extension, as before the declaration", () => {
  const continuer = pagesContinuer();
  assert.ok(continuer.file, "the Manifest declares it");
  const names = ["a.md", "a.MARKDOWN", "a.txt", "a.html", "a.HTM", "a.csv", "a.docx", "a.zip", "a.pdf", "a.png", "a.mdx", "md", "a.md.exe", "a.tar.gz", ".zip"];
  for (const filename of names) assert.equal(continuerReadsFile(continuer, { filename }), oldContinuerReads({ filename }), filename);
  for (const file of [{ filename: "big.pdf", stored: { sha256: "x" }, text: "extracted" }, { filename: "big.docx", stored: { sha256: "x" }, text: "  " }, { filename: "big.docx", stored: { sha256: "x" } }]) {
    assert.equal(continuerReadsFile(continuer, file), oldContinuerReads(file), JSON.stringify(file));
  }
});

test("RAC-418: a plugin that declares .pdf appears for a PDF import and not for a Markdown one; one with no declaration takes every file", () => {
  const continueFrom = (plugin_id: string, file?: { extensions: string[] }) => defineArtifactContinueAction(plugin_id + ".continue", "文档", [],
    { item_kind: "document", artifact_types: [importedDocumentType(1)], ...(file ? { file } : {}) });
  const source = (plugin_id: string, file?: { extensions: string[] }) => ({ plugin_id, name: plugin_id, surface: plugin_id, actions: [continueFrom(plugin_id, file)],
    artifacts: { produces: [], consumes: [importedDocumentType(1)] } });
  const sources = [...artifactProducerSources(), source("example.pdf-reader", { extensions: [".pdf"] }), source("example.any")];
  const continuers = artifactContinuers(importedDocumentType(1), sources);
  const listedFor = (filename: string) => continuers.filter(item => continuerReadsFile(item, { filename })).map(item => item.plugin_id).sort();
  assert.deepEqual(listedFor("report.pdf"), ["example.any", "example.pdf-reader"]);
  assert.deepEqual(listedFor("notes.md"), ["example.any", PAGES_PLUGIN_ID].sort());
  // QEA-80: Pages is offered once for the current schema (1) and not for unsupported schemas.
  assert.deepEqual(artifactContinuers(importedDocumentType(2), sources), []);
  assert.deepEqual(artifactContinuers(importedDocumentType(3), sources), []);
});

test("RAC-418: the Manifest check refuses a file declaration that cannot work", () => {
  const withFile = (file: unknown) => {
    const manifest = structuredClone(pagesManifest);
    const resume = manifest.actions!.find(item => item.capability_id === "pages.artifacts.continue")!;
    Object.assign(resume.action.intake!.accepts![0]!, { file });
    return manifest;
  };
  parsePluginManifest(withFile({ extensions: [".md"], stored_text: true }));
  for (const bad of [{ extensions: [] }, { extensions: ["md"] }, { extensions: [".MD"] }, { extensions: [".md", ".md"] }, { extensions: [".md"], stored_text: "yes" }, { extensions: [".md"], mime: "x" }, "md", null]) {
    assert.throws(() => parsePluginManifest(withFile(bad)), { code: "plugin.declaration_invalid" }, JSON.stringify(bad));
  }
  for (const field of ["file", "continue"] as const) for (const side of ["consumes", "produces"] as const) {
    const manifest = structuredClone(pagesManifest);
    (manifest.artifacts[side][0]! as Record<string, unknown>)[field] = field === "file" ? { extensions: [".md"] } : { capability_id: "pages.artifacts.continue" };
    assert.throws(() => parsePluginManifest(manifest), declarationRefusal(new RegExp(`no longer declares ${field}: "continue from this version" goes on the intake of the continuing action`)), side + " " + field);
  }
});
